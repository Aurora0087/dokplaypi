.PHONY: web build pi

PI_TARGET := aarch64-unknown-linux-musl

web:
	npm --prefix web ci
	npm --prefix web run build

build: web
	cargo build --manifest-path server/Cargo.toml --release --locked
	install -Dm755 server/target/release/dokplaypi build/local/dokplaypi
	rm -rf build/local/web
	cp -R web/dist build/local/web

pi: web
	CC_aarch64_unknown_linux_musl=clang CFLAGS_aarch64_unknown_linux_musl=--target=aarch64-linux-musl CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER=rust-lld cargo build --manifest-path server/Cargo.toml --release --locked --target $(PI_TARGET)
	install -Dm755 server/target/$(PI_TARGET)/release/dokplaypi build/pi/dokplaypi
	rm -rf build/pi/web
	cp -R web/dist build/pi/web
