import { useContext } from "react";
import { isAdultPath } from "../api/adult";
import "../styles/playback.css";
import { PrivateCinema } from "./PrivateCinema";
import { externalPlayers } from "../player/shared/useMediaCore";
import type { VideoPlayerProps } from "../player/shared/types";
import { OrdinaryVideoPlayer } from "../player/spaces/ordinary/OrdinaryVideoPlayer";
import { PrivateLongVideoPlayer } from "../player/spaces/private-long/PrivateLongVideoPlayer";

export { externalPlayers, type VideoPlayerProps };

/**
 * Top-level space router for long-form video playback.
 * Isolates private cinema / adult paths into `spaces/private-long` and
 * ordinary library / files / shares into `spaces/ordinary`, each of which
 * mounts the matching device workspace (`devices/pc`, `devices/ipad`, `devices/phone`).
 */
export function VideoPlayer(props: VideoPlayerProps) {
  const cinema = useContext(PrivateCinema);
  const isPrivateSpace = !!cinema || isAdultPath(props.path);
  return isPrivateSpace ? (
    <PrivateLongVideoPlayer key={props.path} {...props} />
  ) : (
    <OrdinaryVideoPlayer key={props.path} {...props} />
  );
}
