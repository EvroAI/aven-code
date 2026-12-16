import type { ComponentProps } from "react";

import avenMarkUrl from "../assets/aven-mark.png";

// Aven Code: the Aven icon stands in for the T3 wordmark everywhere.
export function T3Wordmark({ alt = "", ...props }: ComponentProps<"img">) {
  return <img {...props} src={avenMarkUrl} alt={alt} draggable={false} />;
}
