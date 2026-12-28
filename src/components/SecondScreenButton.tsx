/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import { type FC } from "react";
import { Button } from "@vector-im/compound-web";

import styles from "./ScreenShareQualityMenu.module.css";
import { type CallViewModel } from "../state/CallViewModel/CallViewModel";
import { useBehavior } from "../useBehavior";
import { hideOwnStreamSetting, useSetting } from "../settings/settings";

/** While you share a screen but have hidden it from yourself: brings it back. */
export const ShowOwnStreamButton: FC<{
  vm: Pick<CallViewModel, "screenCount$">;
}> = ({ vm }) => {
  const count = useBehavior(vm.screenCount$);
  const [hidden, setHidden] = useSetting(hideOwnStreamSetting);
  if (count === 0 || !hidden) return null;
  return (
    <Button
      kind="secondary"
      size="md"
      className={styles.overlayButton}
      title="Your own stream is hidden from you. Everyone else can still see it."
      data-testid="show_own_stream_button"
      onClick={() => setHidden(false)}
    >
      Show my stream
    </Button>
  );
};

/** While you share a screen: shares another as a second stream, or stops it. */
export const SecondScreenButton: FC<{
  vm: Pick<CallViewModel, "screenCount$" | "toggleSecondScreen">;
}> = ({ vm }) => {
  const count = useBehavior(vm.screenCount$);
  if (count === 0 || vm.toggleSecondScreen === null) return null;
  return (
    <Button
      kind="secondary"
      size="md"
      className={styles.overlayButton}
      title={
        count > 1
          ? "Stop sharing the second screen. The first one carries on."
          : "Share another monitor as a second stream"
      }
      data-testid="second_screen_button"
      onClick={vm.toggleSecondScreen}
    >
      {count > 1 ? "Stop 2nd screen" : "Add screen"}
    </Button>
  );
};
