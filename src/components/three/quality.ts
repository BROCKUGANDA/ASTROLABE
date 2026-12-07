"use client";

import { useEffect, useState } from "react";

/**
 * Pixel-ratio policy for the 3D layer, shared by every instrument.
 *
 * A 3x phone screen shades nine times the fragments of a 1x one, and the
 * instruments are animation rather than stills: the extra pixels buy little
 * and cost the frame budget. Coarse pointers are capped lower; desktops keep
 * the full 2x. R3F drops resolution further on its own if frames run long.
 */
export function useCanvasDpr(): [number, number] {
  const [dpr, setDpr] = useState<[number, number]>([1, 2]);
  useEffect(() => {
    const coarse = window.matchMedia("(pointer: coarse)");
    const apply = () => setDpr(coarse.matches ? [1, 1.5] : [1, 2]);
    apply();
    coarse.addEventListener("change", apply);
    return () => coarse.removeEventListener("change", apply);
  }, []);
  return dpr;
}
