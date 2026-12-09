//! Let's Encrypt certificates over HTTP-01. Port 80 must reach the Pi from
//! the internet and the domain's DNS must point at it.

use std::{sync::Arc, time::Duration};

use instant_acme::{
    Account, AccountCredentials, AuthorizationStatus, ChallengeType, Identifier, LetsEncrypt,
    NewAccount, NewOrder, OrderStatus, RetryPolicy,
};

use crate::{Settings, tls::Authority};

const RENEW_AFTER: u64 = 60 * 86_400;

/// Public names that should get a Let's Encrypt certificate.
pub async fn wanted(settings: &Settings) -> (String, Vec<String>) {
    let store = settings.store.lock().await;
    let server = &store.state.server_domain;
    if !(server.https && server.provider == "letsencrypt") {
        return (String::new(), Vec::new());
    }
    let mut names: Vec<String> = store
        .state
        .services
        .values()
        .filter(|service| service.lan_web && is_public(&service.domain))
        .map(|service| service.domain.clone())
        .collect();
    if is_public(&server.domain) {
        names.push(server.domain.clone());
    }
    names.sort();
    names.dedup();
    (server.email.clone(), names)
}

pub fn is_public(name: &str) -> bool {
    name.contains('.') && !name.ends_with(".local")
}

pub async fn renew_loop(settings: Arc<Settings>) {
    let Some(authority) = settings.tls.clone() else {
        return;
    };
    loop {
        let (email, names) = wanted(&settings).await;
        for name in &names {
            let issued = std::fs::read_to_string(
                authority
                    .directory
                    .join("acme")
                    .join(format!("{name}.issued")),
            )
            .ok()
            .and_then(|text| text.trim().parse::<u64>().ok());
            let fresh = issued.is_some_and(|at| crate::store::now() < at + RENEW_AFTER)
                && authority
                    .acme
                    .read()
                    .is_ok_and(|map| map.contains_key(name));
            if fresh {
                set_status(&authority, name, "active");
                continue;
            }
            set_status(&authority, name, "requesting certificate…");
            let message = match obtain(&authority, &email, name).await {
                Ok(()) => "active".to_owned(),
                Err(error) => {
                    eprintln!("Let's Encrypt failed for {name}: {error}");
                    format!("error: {error}")
                }
            };
            set_status(&authority, name, &message);
        }
        if let Ok(mut status) = authority.status.lock() {
            status.retain(|name, _| names.contains(name));
        }
        tokio::select! {
            _ = authority.wake.notified() => {}
            _ = tokio::time::sleep(Duration::from_secs(12 * 3600)) => {}
        }
    }
}

fn set_status(authority: &Authority, name: &str, message: &str) {
    if let Ok(mut status) = authority.status.lock() {
        status.insert(name.to_owned(), message.to_owned());
    }
}

async fn account(authority: &Authority, email: &str) -> Result<Account, String> {
    let path = authority.directory.join("acme").join("account.json");
    let directory = std::env::var("DOKPLAYPI_ACME_DIRECTORY")
        .unwrap_or_else(|_| LetsEncrypt::Production.url().to_owned());
    // Only for tests against a local ACME server such as Pebble.
    let builder = || match std::env::var("DOKPLAYPI_ACME_ROOT") {
        Ok(root) => Account::builder_with_root(root),
        Err(_) => Account::builder(),
    };
    if let Ok(saved) = std::fs::read(&path)
        && let Ok(credentials) = serde_json::from_slice::<AccountCredentials>(&saved)
    {
        return builder()
            .map_err(|e| e.to_string())?
            .from_credentials(credentials)
            .await
            .map_err(|e| e.to_string());
    }
    let contact = format!("mailto:{email}");
    let (account, credentials) = builder()
        .map_err(|e| e.to_string())?
        .create(
            &NewAccount {
                contact: &[contact.as_str()],
                terms_of_service_agreed: true,
                only_return_existing: false,
            },
            directory,
            None,
        )
        .await
        .map_err(|e| format!("could not create the Let's Encrypt account: {e}"))?;
    let json = serde_json::to_vec(&credentials).map_err(|e| e.to_string())?;
    crate::auth::private_write(&path, &json).map_err(|e| e.to_string())?;
    Ok(account)
}

async fn obtain(authority: &Authority, email: &str, name: &str) -> Result<(), String> {
    let account = account(authority, email).await?;
    let identifiers = [Identifier::Dns(name.to_owned())];
    let mut order = account
        .new_order(&NewOrder::new(&identifiers))
        .await
        .map_err(|e| e.to_string())?;
    let mut tokens = Vec::new();
    {
        let mut authorizations = order.authorizations();
        while let Some(result) = authorizations.next().await {
            let mut authz = result.map_err(|e| e.to_string())?;
            if authz.status == AuthorizationStatus::Valid {
                continue;
            }
            let mut challenge = authz
                .challenge(ChallengeType::Http01)
                .ok_or("Let's Encrypt offered no HTTP challenge")?;
            let token = challenge.token.clone();
            let key = challenge.key_authorization().as_str().to_owned();
            if let Ok(mut map) = authority.challenges.lock() {
                map.insert(token.clone(), key);
            }
            tokens.push(token);
            challenge.set_ready().await.map_err(|e| e.to_string())?;
        }
    }
    let status = order.poll_ready(&RetryPolicy::default()).await;
    if let Ok(mut map) = authority.challenges.lock() {
        for token in &tokens {
            map.remove(token);
        }
    }
    let status = status.map_err(|e| e.to_string())?;
    if status != OrderStatus::Ready {
        return Err(format!(
            "validation failed ({status:?}). Check that {name} points to this Pi and port 80 is forwarded to it"
        ));
    }
    let key = order.finalize().await.map_err(|e| e.to_string())?;
    let chain = order
        .poll_certificate(&RetryPolicy::default())
        .await
        .map_err(|e| e.to_string())?;
    let certified = crate::tls::certified(&chain, &key)?;
    let base = authority.directory.join("acme");
    crate::auth::private_write(&base.join(format!("{name}.key")), key.as_bytes())
        .map_err(|e| e.to_string())?;
    crate::auth::private_write(&base.join(format!("{name}.pem")), chain.as_bytes())
        .map_err(|e| e.to_string())?;
    crate::auth::private_write(
        &base.join(format!("{name}.issued")),
        crate::store::now().to_string().as_bytes(),
    )
    .map_err(|e| e.to_string())?;
    if let Ok(mut map) = authority.acme.write() {
        map.insert(name.to_owned(), certified);
    }
    Ok(())
}
