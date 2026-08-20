import fs from "node:fs";
import path from "node:path";

import selfsigned from "selfsigned";

import { config } from "@/config";

const CERT_CACHE_FILE = path.join(config.SHELLULAR_DIR, "local-cert.json");
/**
 * Long-lived on purpose: this cert is never chain-validated by a public root
 * (it's manually trusted per device), so the usual public-CA expiry limits
 * don't apply. A short expiry would just mean re-trusting it on every device
 * periodically for no benefit.
 */
const CERT_DAYS = 3650;

export interface TlsCredentials {
	key: string;
	cert: string;
}

interface CachedCert extends TlsCredentials {
	hosts: string[];
	expiresAt: number;
}

/**
 * A self-signed TLS cert for shellular-local's own HTTPS server, cached on
 * disk so a phone that's trusted it once keeps trusting it across restarts.
 * Only regenerated when the set of hosts it must cover changes (e.g. the
 * laptop got a new LAN IP from DHCP) or the cache is missing/expired.
 */
export function getOrCreateLocalCert(hosts: string[]): TlsCredentials {
	const cached = readCache();
	if (
		cached &&
		coversHosts(cached.hosts, hosts) &&
		cached.expiresAt > Date.now()
	) {
		return { key: cached.key, cert: cached.cert };
	}

	const generated = generateCert(hosts);
	writeCache({
		...generated,
		hosts,
		// A day of slack under the cert's real notAfter so we never serve a
		// credential that's already (or about to be) expired.
		expiresAt: Date.now() + (CERT_DAYS - 1) * 24 * 60 * 60 * 1000,
	});
	return generated;
}

function coversHosts(cachedHosts: string[], requestedHosts: string[]): boolean {
	return requestedHosts.every((host) => cachedHosts.includes(host));
}

const IPV4_PATTERN = /^\d{1,3}(\.\d{1,3}){3}$/;

function generateCert(hosts: string[]): TlsCredentials {
	// x509 GeneralName types: 2 = dNSName, 7 = iPAddress.
	const altNames = hosts.map((host) =>
		IPV4_PATTERN.test(host) ? { type: 7, ip: host } : { type: 2, value: host },
	);

	const pems = selfsigned.generate(
		[{ name: "commonName", value: hosts[0] ?? "localhost" }],
		{
			days: CERT_DAYS,
			keySize: 2048,
			algorithm: "sha256",
			extensions: [
				{ name: "basicConstraints", cA: false },
				{
					name: "keyUsage",
					digitalSignature: true,
					keyEncipherment: true,
				},
				{ name: "extKeyUsage", serverAuth: true },
				{ name: "subjectAltName", altNames },
			],
		},
	);

	return { key: pems.private, cert: pems.cert };
}

function readCache(): CachedCert | null {
	try {
		const parsed = JSON.parse(
			fs.readFileSync(CERT_CACHE_FILE, "utf-8"),
		) as Partial<CachedCert>;
		if (
			typeof parsed.key === "string" &&
			typeof parsed.cert === "string" &&
			Array.isArray(parsed.hosts) &&
			typeof parsed.expiresAt === "number"
		) {
			return parsed as CachedCert;
		}
	} catch {
		// Missing or corrupt — treated as no cache, a fresh cert is generated.
	}
	return null;
}

function writeCache(entry: CachedCert): void {
	fs.writeFileSync(CERT_CACHE_FILE, JSON.stringify(entry), { mode: 0o600 });
}
