import { formatConnectionString } from "lib/e2ee";
import { getSavedHosts } from "lib/machines";
import { getBaseServerUrl } from "lib/settings";

export function isDevAutoConnectEnabled(): boolean {
	return process.env.DEV_MODE || process.env.SELF_HOSTED;
}

export async function fetchLocalPairingCode(): Promise<string | null> {
	try {
		const baseUrl = await getBaseServerUrl();
		const res = await fetch(`${baseUrl}/local/pairing`);
		const json = (await res.json().catch(() => ({}))) as {
			success?: boolean;
			data?: { connectionCode?: string };
		};
		const code = json.data?.connectionCode?.trim();
		return json.success && code ? code : null;
	} catch {
		return null;
	}
}

/** Resolve a dev connection string: saved host first, then LAN pairing endpoint. */
export async function resolveDevConnectionCode(): Promise<string | null> {
	const hosts = await getSavedHosts();
	if (hosts.length > 0) {
		return formatConnectionString(hosts[0].hostId, hosts[0].encryptionKey);
	}
	return fetchLocalPairingCode();
}
