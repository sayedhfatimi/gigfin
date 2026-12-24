"use client";

import { useTheme } from "next-themes";
import { useCallback, useEffect, useRef, useState } from "react";
import { bucketConnections, shouldDrawFrame, stepScale } from "@/lib/particles";

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  opacity: number;
}

interface ParticleBackgroundProps {
  particleCount?: number;
  connectionDistance?: number;
  speed?: number;
  maxOpacity?: number;
  showConnections?: boolean;
  mouseInteraction?: boolean;
}

/**
 * Ambient canvas background — slowly drifting particles connected by faint
 * lines, with a subtle parallax response to the cursor. Mounted once at the
 * layout root; sits fixed at z-0 so content scrolls over a stationary field.
 *
 * Colours derive from the GigFin palette (emerald primary on slate):
 *   dark mode  → bright emerald (visible on the dark slate background)
 *   light mode → the brand emerald (#108050)
 *
 * Dependency-free; adapted from the shared valeon/plutarc/vocasync component.
 *
 * Battery budget (R4-14): under `prefers-reduced-motion` it draws one static
 * frame and never animates; otherwise it pauses while the tab is hidden,
 * draws at most ~30 frames a second, and strokes connection lines in a few
 * opacity bands rather than one stroke per line.
 */

const CONNECTION_BANDS = 4;

function usePrefersReducedMotion(): boolean {
  // Read up front (it doesn't affect markup) so a reduced-motion user never
  // gets even a first animated frame.
  const [reduced, setReduced] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(query.matches);
    const onChange = () => setReduced(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return reduced;
}
export function ParticleBackground({
  particleCount = 80,
  connectionDistance = 120,
  speed = 0.3,
  maxOpacity = 0.5,
  showConnections = true,
  mouseInteraction = true,
}: ParticleBackgroundProps = {}) {
  const { resolvedTheme } = useTheme();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const particlesRef = useRef<Particle[]>([]);
  const animationRef = useRef<number>(0);
  const mouseRef = useRef({ x: -1000, y: -1000 });
  const isDark = resolvedTheme === "dark";
  const reducedMotion = usePrefersReducedMotion();
  const animated = !reducedMotion;
  const interactive = mouseInteraction && animated;

  const initParticles = useCallback(
    (width: number, height: number) => {
      const particles: Particle[] = [];
      for (let i = 0; i < particleCount; i++) {
        particles.push({
          x: Math.random() * width,
          y: Math.random() * height,
          vx: (Math.random() - 0.5) * speed,
          vy: (Math.random() - 0.5) * speed,
          radius: Math.random() * 1.5 + 0.5,
          opacity: Math.random() * maxOpacity + 0.1,
        });
      }
      particlesRef.current = particles;
    },
    [particleCount, speed, maxOpacity],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // GigFin emerald: bright emerald on dark, brand emerald (#108050) on light.
    const particleColor = isDark ? "52, 211, 153" : "16, 128, 80";
    const connectionColor = particleColor;

    const draw = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      ctx.clearRect(0, 0, w, h);
      const particles = particlesRef.current;

      for (const p of particles) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${particleColor},${p.opacity})`;
        ctx.fill();
      }

      if (showConnections) {
        ctx.lineWidth = 0.5;
        const bands = bucketConnections(
          particles,
          connectionDistance,
          CONNECTION_BANDS,
        );
        bands.forEach((pairs, band) => {
          if (pairs.length === 0) return;
          // The band's middle strength, at the original 0.15 peak opacity.
          const opacity = ((band + 0.5) / CONNECTION_BANDS) * 0.15;
          ctx.beginPath();
          for (const [i, j] of pairs) {
            ctx.moveTo(particles[i].x, particles[i].y);
            ctx.lineTo(particles[j].x, particles[j].y);
          }
          ctx.strokeStyle = `rgba(${connectionColor},${opacity})`;
          ctx.stroke();
        });
      }
    };

    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = window.innerWidth * dpr;
      canvas.height = window.innerHeight * dpr;
      canvas.style.width = `${window.innerWidth}px`;
      canvas.style.height = `${window.innerHeight}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (particlesRef.current.length === 0) {
        initParticles(window.innerWidth, window.innerHeight);
      }
      // Resizing clears the canvas; a static frame has to be redrawn.
      if (!animated) draw();
    };

    const handleMouseMove = (e: MouseEvent) => {
      mouseRef.current = { x: e.clientX, y: e.clientY };
    };

    // `k` = how many 60 Hz frames of motion to apply (see stepScale).
    const step = (k: number) => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const mouse = mouseRef.current;

      for (const p of particlesRef.current) {
        p.x += p.vx * k;
        p.y += p.vy * k;

        if (p.x < 0) p.x = w;
        if (p.x > w) p.x = 0;
        if (p.y < 0) p.y = h;
        if (p.y > h) p.y = 0;

        if (interactive) {
          const dx = p.x - mouse.x;
          const dy = p.y - mouse.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < 150 && dist > 0) {
            const force = (150 - dist) / 150;
            p.vx += (dx / dist) * force * 0.02 * k;
            p.vy += (dy / dist) * force * 0.02 * k;
          }
        }

        const currentSpeed = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
        if (currentSpeed > speed * 2) {
          const damping = 0.98 ** k;
          p.vx *= damping;
          p.vy *= damping;
        }
      }
    };

    // null until the first frame after (re)starting, which moves one step.
    let lastDrawn: number | null = null;
    const animate = (now: number) => {
      animationRef.current = requestAnimationFrame(animate);
      if (lastDrawn !== null && !shouldDrawFrame(lastDrawn, now)) return;
      // Move by elapsed time, so speed is the same at any draw rate.
      step(lastDrawn === null ? 1 : stepScale(now - lastDrawn));
      lastDrawn = now;
      draw();
    };

    const start = () => {
      cancelAnimationFrame(animationRef.current);
      lastDrawn = null;
      animationRef.current = requestAnimationFrame(animate);
    };
    const stop = () => cancelAnimationFrame(animationRef.current);
    // No drawing at all while the tab is hidden.
    const onVisibility = () => {
      if (document.visibilityState === "hidden") stop();
      else start();
    };

    resize();
    window.addEventListener("resize", resize);
    if (animated) {
      if (document.visibilityState !== "hidden") start();
      document.addEventListener("visibilitychange", onVisibility);
    }
    if (interactive) {
      window.addEventListener("mousemove", handleMouseMove);
    }

    return () => {
      stop();
      window.removeEventListener("resize", resize);
      window.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [
    initParticles,
    showConnections,
    connectionDistance,
    interactive,
    animated,
    speed,
    isDark,
  ]);

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none fixed inset-0 z-0 print:hidden"
    />
  );
}
