import { usePlayerDevice } from "./device";
import type { SpaceAdapter, VideoPlayerProps } from "./types";
import { PcPlayerWorkspace } from "../devices/pc/PcPlayerWorkspace";
import { IpadPlayerWorkspace } from "../devices/ipad/IpadPlayerWorkspace";
import { PhonePlayerWorkspace } from "../devices/phone/PhonePlayerWorkspace";

export function DeviceWorkspaceRouter({
  props,
  space,
}: {
  props: VideoPlayerProps;
  space: SpaceAdapter;
}) {
  const { device, isNarrow, canHover } = usePlayerDevice();
  if (device === "pc") {
    return (
      <PcPlayerWorkspace
        props={props}
        space={space}
        isNarrow={isNarrow}
        allowHover={canHover}
      />
    );
  }
  if (device === "ipad") {
    return <IpadPlayerWorkspace props={props} space={space} />;
  }
  return <PhonePlayerWorkspace props={props} space={space} isNarrow={isNarrow} />;
}
