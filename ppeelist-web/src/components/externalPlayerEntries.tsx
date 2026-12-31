import { MonitorPlayIcon } from "@phosphor-icons/react";
import { detectClientOS, type ExternalPlayerOption } from "../lib/externalPlayers";
import { savePreferredExternal } from "../lib/playerPrefs";
import type { MenuEntry } from "./Menu";

type Player = Pick<ExternalPlayerOption, "label" | "href" | "kind" | "badge">;

// The UA identifies the platform only. Neither a registered protocol nor a
// successful app launch can be inferred from clicking a deep link.
export function externalPlayerEntries(options: {
  players: () => Player[];
  episode?: string;
  choosing?: boolean;
  choose: () => void;
  previous: string;
  remember: (label: string) => void;
}): MenuEntry[] {
  const windows = detectClientOS().os === "windows";
  if (windows && !options.choosing) {
    return [
      { heading: options.episode ? `外部播放 · ${options.episode}` : "外部播放 · Windows" },
      { label: "手动选择播放器", icon: <MonitorPlayIcon size={15} />, run: options.choose },
    ];
  }
  return [
    { heading: !windows && options.episode ? `选择播放器 · ${options.episode}` : "请选择已安装的播放器" },
    ...options.players().map(player => ({
      label: player.kind === "connector" ? `${player.label}（${player.badge ?? "媒体库"}）`
        : player.label === options.previous ? `${player.label}（上次选择）` : player.label,
      icon: <MonitorPlayIcon size={15} />,
      run: () => {
        if (player.kind !== "connector") {
          savePreferredExternal(player.label);
          options.remember(player.label);
        }
        window.location.href = player.href;
      },
    })),
  ];
}
