/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/
// Modified 22 Dec 2026 (Panzermaus): see MODIFICATIONS.md

import { useEffect } from "react";
import { createLocalMedia, type LocalMedia } from "@element-hq/matrixrtc-sdk";

import { effectiveMediaQuality } from "./config/effectiveMediaQuality";
import { useInitial } from "./useInitial";

/**
 * Local media for the lobby to open and the join to take over, released with
 * the component where the join never comes.
 */
export function useLocalMedia(): LocalMedia {
  const media = useInitial(() =>
    // The quality the join is given, so that a camera opened in the lobby has
    // the same resolution as one opened by a join without a lobby.
    createLocalMedia({ mediaQuality: effectiveMediaQuality() }),
  );
  useEffect(() => (): void => media.stop(), [media]);
  return media;
}
