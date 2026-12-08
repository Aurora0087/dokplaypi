use serde::Serialize;
use std::{fs, mem::MaybeUninit};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostStats {
    hostname: String,
    memory_total: u64,
    memory_used: u64,
    disk_total: u64,
    disk_used: u64,
    load: String,
    cpu_total: u64,
    cpu_idle: u64,
    /// Bytes since boot, summed over every interface except loopback.
    net_rx: u64,
    net_tx: u64,
    /// Bytes since boot on the SD card or other whole disks.
    disk_read: u64,
    disk_write: u64,
    /// KiB, from /proc/meminfo.
    swap_total: u64,
    swap_used: u64,
    /// SoC temperature in °C, when the thermal zone exists.
    temperature: Option<f32>,
}

fn network() -> (u64, u64) {
    let text = fs::read_to_string("/proc/net/dev").unwrap_or_default();
    text.lines()
        .skip(2)
        .filter_map(|line| {
            let (name, rest) = line.split_once(':')?;
            if name.trim() == "lo" {
                return None;
            }
            let fields: Vec<u64> = rest
                .split_whitespace()
                .filter_map(|v| v.parse().ok())
                .collect();
            Some((*fields.first()?, *fields.get(8)?))
        })
        .fold((0, 0), |(rx, tx), (r, t)| (rx + r, tx + t))
}

fn disks() -> (u64, u64) {
    let text = fs::read_to_string("/proc/diskstats").unwrap_or_default();
    text.lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.split_whitespace().collect();
            let name = *fields.get(2)?;
            // Whole devices only, so partitions are not counted twice.
            let whole = (name.starts_with("mmcblk") && !name.contains('p'))
                || (name.starts_with("sd") && !name.ends_with(|c: char| c.is_ascii_digit()))
                || (name.starts_with("nvme") && !name.contains('p'));
            if !whole {
                return None;
            }
            let read: u64 = fields.get(5)?.parse().ok()?;
            let written: u64 = fields.get(9)?.parse().ok()?;
            Some((read * 512, written * 512))
        })
        .fold((0, 0), |(r, w), (a, b)| (r + a, w + b))
}

pub fn hostname() -> String {
    fs::read_to_string("/proc/sys/kernel/hostname")
        .unwrap_or_default()
        .trim()
        .to_owned()
}

pub fn read() -> HostStats {
    let mut total: u64 = 0;
    let mut available = 0;
    let mut swap_total = 0;
    let mut swap_free = 0;
    for line in fs::read_to_string("/proc/meminfo")
        .unwrap_or_default()
        .lines()
    {
        let mut fields = line.split_whitespace();
        match fields.next() {
            Some("MemTotal:") => {
                total = fields
                    .next()
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0)
            }
            Some("SwapTotal:") => {
                swap_total = fields
                    .next()
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0)
            }
            Some("SwapFree:") => {
                swap_free = fields
                    .next()
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0)
            }
            Some("MemAvailable:") => {
                available = fields
                    .next()
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0)
            }
            _ => {}
        }
    }
    let mut disk_total = 0;
    let mut disk_used = 0;
    let mut storage = MaybeUninit::<libc::statvfs>::uninit();
    // statvfs initializes the output struct when it returns zero.
    if unsafe { libc::statvfs(c"/".as_ptr(), storage.as_mut_ptr()) } == 0 {
        let storage = unsafe { storage.assume_init() };
        disk_total = storage.f_blocks.saturating_mul(storage.f_frsize) / 1024;
        disk_used = storage
            .f_blocks
            .saturating_sub(storage.f_bfree)
            .saturating_mul(storage.f_frsize)
            / 1024;
    }
    let cpu = fs::read_to_string("/proc/stat").unwrap_or_default();
    let ticks: Vec<u64> = cpu
        .lines()
        .next()
        .unwrap_or("")
        .split_whitespace()
        .skip(1)
        .take(8)
        .filter_map(|part| part.parse().ok())
        .collect();
    let (net_rx, net_tx) = network();
    let (disk_read, disk_write) = disks();
    let temperature = fs::read_to_string("/sys/class/thermal/thermal_zone0/temp")
        .ok()
        .and_then(|text| text.trim().parse::<f32>().ok())
        .map(|milli| (milli / 100.0).round() / 10.0);
    HostStats {
        swap_total,
        swap_used: swap_total.saturating_sub(swap_free),
        temperature,
        net_rx,
        net_tx,
        disk_read,
        disk_write,
        cpu_total: ticks.iter().sum(),
        cpu_idle: ticks.get(3).unwrap_or(&0) + ticks.get(4).unwrap_or(&0),
        hostname: hostname(),
        memory_total: total,
        memory_used: total.saturating_sub(available),
        disk_total,
        disk_used,
        load: fs::read_to_string("/proc/loadavg")
            .unwrap_or_default()
            .split_whitespace()
            .next()
            .unwrap_or("")
            .to_owned(),
    }
}
