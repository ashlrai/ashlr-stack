import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

/**
 * Scroll-driven choreography — one function, called once from <SmoothScroll>.
 *
 * Every moment registers a ScrollTrigger that can be safely re-run on HMR.
 * Trigger invalidation happens on window resize via ScrollTrigger.refresh().
 */

let installed = false;

export function installScrollChoreo(): void {
  if (installed || typeof window === "undefined") return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    installed = true;
    return; // let CSS reveal states show instantly
  }

  gsap.registerPlugin(ScrollTrigger);
  installed = true;

  // ─── 1. Generic .reveal entries ────────────────────────────────────
  const reveals = document.querySelectorAll<HTMLElement>("[data-reveal]");
  for (const el of reveals) {
    gsap.fromTo(
      el,
      { autoAlpha: 0, y: 14 },
      {
        autoAlpha: 1,
        y: 0,
        duration: 0.7,
        ease: "power3.out",
        scrollTrigger: {
          trigger: el,
          start: "top 88%",
          toggleActions: "play none none reverse",
        },
      },
    );
  }
}
