import themes from "themes";
import bridge from "./bridge";

const lab = bridge("Lab");

export default {
	open(url?: string, server?: string): Promise<void> {
		const t =
			(themes.current?.json as Record<string, string> | undefined) ?? {};
		return lab("open", [url, t, server]) as Promise<void>;
	},
};
