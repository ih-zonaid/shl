import { BUILTIN_AGENT_DESCRIPTORS } from "./agents";
import { ACP } from "./base";

export class CommandCode extends ACP {
	static create() {
		return new CommandCode(BUILTIN_AGENT_DESCRIPTORS["command-code"]);
	}
}
