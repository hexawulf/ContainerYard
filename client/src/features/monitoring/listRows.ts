import type { CSSProperties } from "react";

/** Tells .list-window (index.css) how many rows the list has, so that it knows its height before they are drawn. */
export const listRows = (count: number) => ({ "--rows": count }) as CSSProperties;
