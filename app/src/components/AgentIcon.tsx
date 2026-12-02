import { getAgentIcon } from "lib/agents";
import type { AcpAgentInfo } from "state/acp";
import antigravityIcon from "res/antigravity.png";
import commandCodeIcon from "res/command-code.png";

const AGENT_ICONS: Partial<Record<AcpAgentInfo["id"], string>> = {
	antigravity: antigravityIcon,
	"command-code": commandCodeIcon,
};

interface AgentIconProps {
	agent: Pick<AcpAgentInfo, "id" | "icon" | "name" | "title">;
	className?: string;
}

export default function AgentIcon({ agent, className }: AgentIconProps) {
	const label = agent.title || agent.name;

	const staticIcon = AGENT_ICONS[agent.id];

	if (agent.icon || staticIcon) {
		return (
			<img
				className={className}
				src={agent.icon || staticIcon}
				alt=""
				aria-hidden="true"
				loading="lazy"
				decoding="async"
				onError={(event) => {
					event.currentTarget.style.display = "none";
				}}
			/>
		);
	}

	return (
		<span
			className={`${className ? `${className} ` : ""}${getAgentIcon(agent.id)}`}
			aria-hidden="true"
			title={label}
		/>
	);
}
