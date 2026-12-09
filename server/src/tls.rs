//! HTTPS for `.local` names. Public CAs never sign `.local`, so Dokplaypi
//! keeps its own CA. Its certificate is name-constrained to `.local`, so it
//! cannot vouch for any real website even if its key leaked.

use std::os::unix::fs::DirBuilderExt;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::{Arc, Mutex, RwLock},
};

use rcgen::{
    BasicConstraints, Certificate, CertificateParams, DistinguishedName, DnType,
    ExtendedKeyUsagePurpose, GeneralSubtree, IsCa, KeyPair, KeyUsagePurpose, NameConstraints,
};
use rustls::{
    pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer},
    server::{ClientHello, ResolvesServerCert},
    sign::CertifiedKey,
};

const DAY: u64 = 86_400;

/// Civil date (UTC) for a Unix time, so certificates get exact validity windows.
fn ymd(seconds: u64) -> (i32, u8, u8) {
    let days = (seconds / DAY) as i64 + 719_468;
    let era = days.div_euclid(146_097);
    let doe = days - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u8;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u8;
    let y = (yoe + era * 400 + i64::from(m <= 2)) as i32;
    (y, m, d)
}

fn date(seconds: u64) -> time::OffsetDateTime {
    let (y, m, d) = ymd(seconds);
    rcgen::date_time_ymd(y, m, d)
}

fn ca_params() -> CertificateParams {
    let mut params = CertificateParams::default();
    let mut name = DistinguishedName::new();
    name.push(
        DnType::CommonName,
        format!("Dokplaypi Local CA ({})", crate::stats::hostname()),
    );
    params.distinguished_name = name;
    params.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
    params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
    params.name_constraints = Some(NameConstraints {
        permitted_subtrees: vec![GeneralSubtree::DnsName("local".into())],
        excluded_subtrees: vec![],
    });
    params
}

pub struct Authority {
    certificate: Certificate,
    key: KeyPair,
    der: CertificateDer<'static>,
    /// Names the proxy serves; certificates are only made for these.
    pub names: RwLock<HashSet<String>>,
    cache: Mutex<HashMap<String, (u64, Arc<CertifiedKey>)>>,
    /// Uploaded certificates, tried for any name they are valid for.
    pub custom: RwLock<Vec<(String, Arc<CertifiedKey>)>>,
    /// Let's Encrypt certificates by exact name.
    pub acme: RwLock<HashMap<String, Arc<CertifiedKey>>>,
    /// HTTP-01 challenge token -> key authorization, served on port 80.
    pub challenges: Mutex<HashMap<String, String>>,
    pub directory: std::path::PathBuf,
    /// Let's Encrypt progress per name, shown in the dashboard.
    pub status: Mutex<std::collections::BTreeMap<String, String>>,
    /// Wakes the renewal loop after settings change.
    pub wake: tokio::sync::Notify,
}

impl std::fmt::Debug for Authority {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Authority")
    }
}

impl Authority {
    /// Loads the CA from `data/tls`, creating it on first start.
    pub fn open(data: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        let directory = data.join("tls");
        for sub in ["", "custom", "acme"] {
            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(directory.join(sub))?;
        }
        let key_path = directory.join("ca.key");
        let cert_path = directory.join("ca.pem");
        let key = match std::fs::read_to_string(&key_path) {
            Ok(pem) => KeyPair::from_pem(&pem)?,
            Err(_) => {
                let key = KeyPair::generate()?;
                let mut params = ca_params();
                let now = crate::store::now();
                params.not_before = date(now - DAY);
                params.not_after = date(now + 20 * 365 * DAY);
                let certificate = params.self_signed(&key)?;
                crate::auth::private_write(&key_path, key.serialize_pem().as_bytes())?;
                crate::auth::private_write(&cert_path, certificate.pem().as_bytes())?;
                key
            }
        };
        let pem = std::fs::read_to_string(&cert_path)?;
        let der = rustls_pemfile_der(&pem).ok_or("tls/ca.pem is not a certificate")?;
        // Same subject and key as the saved CA, so leaves chain to it.
        let certificate = ca_params().self_signed(&key)?;
        Ok(Self {
            certificate,
            key,
            der,
            names: RwLock::new(HashSet::new()),
            cache: Mutex::new(HashMap::new()),
            custom: RwLock::new(Vec::new()),
            acme: RwLock::new(HashMap::new()),
            challenges: Mutex::new(HashMap::new()),
            directory,
            status: Mutex::new(Default::default()),
            wake: tokio::sync::Notify::new(),
        })
    }

    pub fn pem(&self) -> String {
        let body = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &self.der);
        let lines: Vec<&str> = body
            .as_bytes()
            .chunks(64)
            .map(|chunk| std::str::from_utf8(chunk).unwrap_or_default())
            .collect();
        format!(
            "-----BEGIN CERTIFICATE-----\n{}\n-----END CERTIFICATE-----\n",
            lines.join("\n")
        )
    }

    fn issue(&self, name: &str) -> Option<Arc<CertifiedKey>> {
        let now = crate::store::now();
        if let Some((expires, key)) = self.cache.lock().ok()?.get(name)
            && *expires > now + 30 * DAY
        {
            return Some(Arc::clone(key));
        }
        let key = KeyPair::generate().ok()?;
        let mut params = CertificateParams::new(vec![name.to_owned()]).ok()?;
        params.distinguished_name.push(DnType::CommonName, name);
        params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
        params.key_usages = vec![KeyUsagePurpose::DigitalSignature];
        params.not_before = date(now - DAY);
        // Browsers reject leaf certificates valid for more than 398 days.
        let expires = now + 390 * DAY;
        params.not_after = date(expires);
        let leaf = params
            .signed_by(&key, &self.certificate, &self.key)
            .map_err(|e| eprintln!("tls: could not sign {name}: {e}"))
            .ok()?;
        let private = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key.serialize_der()));
        let signer = rustls::crypto::ring::sign::any_supported_type(&private)
            .map_err(|e| eprintln!("tls: unusable key for {name}: {e}"))
            .ok()?;
        let certified = Arc::new(CertifiedKey::new(
            vec![leaf.der().clone(), self.der.clone()],
            signer,
        ));
        self.cache
            .lock()
            .ok()?
            .insert(name.to_owned(), (expires, Arc::clone(&certified)));
        Some(certified)
    }
}

fn rustls_pemfile_der(pem: &str) -> Option<CertificateDer<'static>> {
    let body: String = pem
        .lines()
        .skip_while(|line| !line.starts_with("-----BEGIN CERTIFICATE"))
        .skip(1)
        .take_while(|line| !line.starts_with("-----END"))
        .collect();
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, body).ok()?;
    Some(CertificateDer::from(bytes))
}

/// Parses a PEM chain and key into something rustls can serve, checking
/// that the key belongs to the first certificate.
pub fn certified(chain_pem: &str, key_pem: &str) -> Result<Arc<CertifiedKey>, String> {
    use rustls::pki_types::pem::PemObject;
    let chain: Vec<CertificateDer<'static>> = CertificateDer::pem_slice_iter(chain_pem.as_bytes())
        .collect::<Result<_, _>>()
        .map_err(|_| "the certificate is not valid PEM".to_owned())?;
    if chain.is_empty() {
        return Err("no certificate found; paste the -----BEGIN CERTIFICATE----- block".into());
    }
    webpki::EndEntityCert::try_from(&chain[0])
        .map_err(|_| "the first certificate could not be read".to_owned())?;
    let key = PrivateKeyDer::from_pem_slice(key_pem.as_bytes())
        .map_err(|_| "the private key is not valid PEM (PKCS#8, RSA or EC)".to_owned())?;
    let signer = rustls::crypto::ring::sign::any_supported_type(&key)
        .map_err(|_| "this private key type is not supported".to_owned())?;
    let certified = CertifiedKey::new(chain, signer);
    certified
        .keys_match()
        .map_err(|_| "the private key does not match the certificate".to_owned())?;
    Ok(Arc::new(certified))
}

/// Whether a certificate covers `name` (exact or wildcard SAN).
pub fn covers(key: &CertifiedKey, name: &str) -> bool {
    let Some(first) = key.cert.first() else {
        return false;
    };
    let Ok(server) = rustls::pki_types::ServerName::try_from(name) else {
        return false;
    };
    webpki::EndEntityCert::try_from(first)
        .is_ok_and(|cert| cert.verify_is_valid_for_subject_name(&server).is_ok())
}

impl Authority {
    fn custom_for(&self, name: &str) -> Option<Arc<CertifiedKey>> {
        self.custom
            .read()
            .ok()?
            .iter()
            .find(|(_, key)| covers(key, name))
            .map(|(_, key)| Arc::clone(key))
    }

    /// Loads uploaded and Let's Encrypt certificates from disk.
    pub fn load_saved(&self) {
        let mut custom = Vec::new();
        if let Ok(entries) = std::fs::read_dir(self.directory.join("custom")) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().is_some_and(|e| e == "pem")
                    && let (Ok(chain), Ok(key)) = (
                        std::fs::read_to_string(&path),
                        std::fs::read_to_string(path.with_extension("key")),
                    )
                    && let Ok(certified) = certified(&chain, &key)
                {
                    let id = path
                        .file_stem()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned();
                    custom.push((id, certified));
                }
            }
        }
        if let Ok(mut slot) = self.custom.write() {
            *slot = custom;
        }
        let mut acme = HashMap::new();
        if let Ok(entries) = std::fs::read_dir(self.directory.join("acme")) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().is_some_and(|e| e == "pem")
                    && let (Ok(chain), Ok(key)) = (
                        std::fs::read_to_string(&path),
                        std::fs::read_to_string(path.with_extension("key")),
                    )
                    && let Ok(certified) = certified(&chain, &key)
                {
                    let name = path
                        .file_stem()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned();
                    acme.insert(name, certified);
                }
            }
        }
        if let Ok(mut slot) = self.acme.write() {
            *slot = acme;
        }
    }
}

impl ResolvesServerCert for Authority {
    fn resolve(&self, hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        let name = hello.server_name()?.to_ascii_lowercase();
        if let Some(key) = self.acme.read().ok()?.get(&name) {
            return Some(Arc::clone(key));
        }
        if let Some(key) = self.custom_for(&name) {
            return Some(key);
        }
        if !name.ends_with(".local") || !self.names.read().ok()?.contains(&name) {
            return None;
        }
        self.issue(&name)
    }
}

#[allow(deprecated)] // ring lacks post-quantum key exchange; fine for a LAN CA.
pub fn acceptor(authority: Arc<Authority>) -> tokio_rustls::TlsAcceptor {
    let mut config = rustls::ServerConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .expect("ring supports the default TLS versions")
    .with_no_client_auth()
    .with_cert_resolver(authority);
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    tokio_rustls::TlsAcceptor::from(Arc::new(config))
}

#[cfg(test)]
mod tests {
    #[test]
    fn civil_dates() {
        assert_eq!(super::ymd(0), (1970, 1, 1));
        assert_eq!(super::ymd(951_782_400), (2000, 2, 29));
        assert_eq!(super::ymd(1_796_774_400), (2026, 12, 9));
    }
}

#[cfg(test)]
mod issue_tests {
    #[test]
    fn issues_leaf() {
        let dir = std::env::temp_dir().join(format!("dp-tls-{}", std::process::id()));
        let authority = super::Authority::open(&dir).expect("open");
        authority.names.write().unwrap().insert("a.local".into());
        let leaf = super::Authority::issue(&authority, "a.local");
        std::fs::remove_dir_all(&dir).ok();
        assert!(leaf.is_some());
    }
}
