import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import * as React from 'react';
import CrazyGLWrapper, { useHeroAnimationFrame, useHeroReady, } from '@crazygl/core';
import metadata from './metadata.json';
import './style.css';
/* ─────────────────────────────────────────────────────────────────────────
   Kinetic Split Typography.

   Concept
     A bold grotesk headline is rendered once to a high-DPR offscreen
     canvas, then sliced into N horizontal bands. Each band is a positioned
     <div> whose background-image is the SAME rasterised headline, offset
     vertically so only its own row shows. Each band carries an independent
     X offset, a small Z depth, and reacts to pointer parallax — bands that
     read as "closer" move more.

   Why canvas-rasterise rather than per-band <span> text?
     Native HTML text reflows differently at sub-pixel positions on
     different browsers/zoom levels — bands would visibly drift apart at the
     cut line. By rasterising once at high DPR and slicing the bitmap, every
     band shares the exact same kerning and metric, so even at pixel-perfect
     alignment there's no perceptible seam.

   Single-subject content model
     The hero renders ONE headline string as the effect. Per the skill's
     "single-subject heroes" guidance there is no contentType triad — just
     heading (the sliced word) + optional subheading + optional CTA.

   Layout
     • The headline image is rasterised at the hero's CSS pixel width.
     • The band stack is absolutely centred in the stage. Its width equals
       the raster width; each band is full-stack-width and `imageH / N` tall.
       background-position `center -(i*bandH)px` reveals exactly that row, so
       the stack reconstructs the headline pixel-for-pixel at rest.
     • Each band clips its own box (overflow hidden) so an X translation
       slides the row sideways without leaking neighbouring rows.

   Load animation
     • On mount each band starts translated off-screen, alternating
       left/right (band 0 from one side, band 1 from the other, …).
     • A single closed-form easeOutCubic ramp drives each band toward its
       settled position — no phase machine, no segment seams.
     • Per-band stagger: band i starts `loadStagger * i * 0.18s` later.

   Steady-state motion (never fully static)
     • Each band has a constant micro-drift: a tiny sin oscillation in X
       with a per-band phase so the typography keeps breathing even when the
       pointer is still. Amplitude is bounded so it stays editorial.
     • Pointer parallax: input.x in [-0.5..0.5] × the band's depth gain ×
       pointerParallax, added to the band's transform.
     • Reduced motion freezes the load animation (bands sit at their settled
       offsets immediately) and the drift; the composed wordmark is the
       graceful frozen state.

   Easing
       easeOutCubic(t) = 1 - (1 - t)^3

   Coordinate spaces
     css       — DOM CSS pixels, origin top-left of the hero root.
     bandX     — current X translation of each band in CSS px.
     uv        — runtime.input in [0..1]². input.x-0.5 ∈ [-0.5..0.5].
     depthZ    — CSS z translation in px (small — perspective is shallow).
   ───────────────────────────────────────────────────────────────────── */
const FALLBACK_STACK = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const FAMILIES_WITH_FALLBACK = {
    'Archivo Black': 'Impact, "Arial Black", sans-serif',
    'Bebas Neue': 'Impact, "Arial Narrow", sans-serif',
    Anton: 'Impact, "Arial Narrow", sans-serif',
    'Inter Tight': FALLBACK_STACK,
    Inter: FALLBACK_STACK,
    Oswald: 'Impact, "Arial Narrow", sans-serif',
};
function quotedFamily(family) {
    if (!family || family === 'Inherit')
        return FALLBACK_STACK;
    const fallback = FAMILIES_WITH_FALLBACK[family] ?? FALLBACK_STACK;
    return `"${family}", ${fallback}`;
}
function makeClickHandler(prop) {
    return (e) => {
        if (typeof prop === 'function') {
            e.preventDefault();
            prop(e);
            return;
        }
        if (typeof prop === 'string' && prop.length > 0) {
            e.preventDefault();
            if (typeof window !== 'undefined')
                window.location.href = prop;
        }
    };
}
function parseHex(hex) {
    const h = (hex || '').replace('#', '').trim();
    const f = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const n = parseInt(f.padEnd(6, '0').slice(0, 6), 16);
    if (Number.isNaN(n))
        return [0, 0, 0];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function easeOutCubic(t) {
    const u = 1 - Math.max(0, Math.min(1, t));
    return 1 - u * u * u;
}
/* Deterministic per-band depth factor in [0..1]. A fixed hash on the band
   index (not Math.random) so SSR + every re-render produce the same depth
   pattern. */
function bandDepthFactor(i, total) {
    const x = Math.sin((i + 1) * 12.9898) * 43758.5453;
    const hashIdx = x - Math.floor(x);
    const alt = i % 2 === 0 ? 0.15 : -0.15;
    const t = (i + 0.5) / Math.max(1, total);
    return Math.max(0, Math.min(1, 0.5 + (t - 0.5) * 1.1 + (hashIdx - 0.5) * 0.5 + alt));
}
function KineticSplitTypographyInner(props) {
    const { size, input, reducedMotion, rootRef, heading = 'FUTURES IN MOTION', subheading = '', sliceCount = 10, sliceMaxOffset = 0.035, loadStagger = 0.45, loadDuration = 1.4, pointerParallax = 0.44, headingY = 0.1, depthRange = 0.5, textColor = '#0a0810', bgColor = '#f5f1e8', transparentBackground = false, headingFontFamily = 'Archivo Black', headingFontWeight = '900', ctaLabel = 'View the work', onCTAClick, } = props;
    useHeroReady(props);
    const N = Math.max(2, Math.min(40, Math.round(Number(sliceCount) || 10)));
    const maxOffsetFrac = Math.max(0, Math.min(0.6, Number(sliceMaxOffset) || 0));
    const stagger = Math.max(0, Math.min(1, Number(loadStagger) || 0));
    const duration = Math.max(0.2, Math.min(5, Number(loadDuration) || 1.4));
    const parallaxStrength = Math.max(0, Math.min(3, Number(pointerParallax) || 0));
    const depthSpread = Math.max(0, Math.min(1, Number(depthRange) || 0));
    const weight = String(headingFontWeight ?? '900');
    // Hero size — drives the canvas raster and the steady-state X offset
    // magnitude. Fall back to sane values so SSR / first paint stay stable.
    const W = Math.max(320, Math.floor(size?.width ?? 1280));
    // Rasterised headline as a data URL, referenced by every band's
    // background-image. Re-rendered when content / font / width changes.
    const [bgImage, setBgImage] = React.useState(null);
    const [imageH, setImageH] = React.useState(220);
    const bandRefs = React.useRef([]);
    // Live frame-loop props in a ref so the rAF reads the latest values
    // without restarting on every prop change.
    const liveRef = React.useRef({
        input,
        reducedMotion: !!reducedMotion,
        maxOffsetFrac,
        stagger,
        duration,
        parallaxStrength,
        depthSpread,
        N,
        W,
    });
    liveRef.current.input = input;
    liveRef.current.reducedMotion = !!reducedMotion;
    liveRef.current.maxOffsetFrac = maxOffsetFrac;
    liveRef.current.stagger = stagger;
    liveRef.current.duration = duration;
    liveRef.current.parallaxStrength = parallaxStrength;
    liveRef.current.depthSpread = depthSpread;
    liveRef.current.N = N;
    liveRef.current.W = W;
    // One smoothed pointer X/Y in [-0.5..0.5] so parallax never snaps.
    const smoothPointer = React.useRef({ x: 0, y: 0 });
    const mountedAtRef = React.useRef(0);
    /* ── Rasterise the headline into an offscreen canvas ─────────────── */
    React.useEffect(() => {
        if (typeof document === 'undefined')
            return;
        const text = String(heading || '').trim() || ' ';
        const fontStack = quotedFamily(headingFontFamily);
        let cancelled = false;
        const targetCssW = W;
        let fontPx = Math.max(48, Math.min(280, Math.floor(targetCssW * 0.13)));
        const draw = () => {
            if (cancelled)
                return;
            const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            if (!ctx)
                return;
            // Fit the headline to ~92% of targetCssW by measuring then scaling.
            ctx.font = `${weight} ${fontPx}px ${fontStack}`;
            let m = ctx.measureText(text);
            const fitWidth = targetCssW * 0.92;
            if (m.width > 0) {
                const scale = fitWidth / m.width;
                fontPx = Math.max(32, Math.min(520, fontPx * scale));
                ctx.font = `${weight} ${fontPx}px ${fontStack}`;
                m = ctx.measureText(text);
            }
            const ascent = m.actualBoundingBoxAscent || fontPx * 0.86;
            const descent = m.actualBoundingBoxDescent || fontPx * 0.22;
            const textH = ascent + descent;
            const padY = Math.max(8, Math.round(textH * 0.06));
            const cssH = Math.round(textH + padY * 2);
            const cssW = Math.round(targetCssW);
            canvas.width = Math.floor(cssW * dpr);
            canvas.height = Math.floor(cssH * dpr);
            ctx.scale(dpr, dpr);
            ctx.font = `${weight} ${fontPx}px ${fontStack}`;
            ctx.textBaseline = 'alphabetic';
            ctx.textAlign = 'center';
            ctx.fillStyle = textColor;
            ctx.fillText(text, cssW * 0.5, padY + ascent);
            try {
                const url = canvas.toDataURL('image/png');
                if (!cancelled) {
                    setBgImage(url);
                    setImageH(cssH);
                }
            }
            catch (err) {
                // eslint-disable-next-line no-console
                console.warn('[kinetic-split-typography] failed to rasterise headline:', err);
            }
        };
        // First paint with whatever face is loaded, then re-raster once
        // document.fonts has the selected face ready.
        const fonts = document.fonts;
        const family = headingFontFamily && headingFontFamily !== 'Inherit' ? headingFontFamily : null;
        draw();
        if (fonts?.load && family) {
            Promise.all([
                fonts.load(`${weight} 64px "${family}"`).catch(() => { }),
                fonts.ready?.catch?.(() => { }) ?? Promise.resolve(),
            ]).then(() => {
                if (!cancelled)
                    draw();
            });
        }
        else if (fonts?.ready) {
            fonts.ready.then(() => {
                if (!cancelled)
                    draw();
            }).catch(() => { });
        }
        return () => {
            cancelled = true;
        };
    }, [heading, headingFontFamily, weight, textColor, W]);
    /* ── Mount time anchor ─────────────────────────────────────────── */
    React.useEffect(() => {
        mountedAtRef.current = performance.now();
    }, []);
    /* ── Per-band data: deterministic depth + sign of static offset. */
    const bands = React.useMemo(() => {
        const out = [];
        for (let i = 0; i < N; i++) {
            const depth = bandDepthFactor(i, N);
            const x = Math.sin((i + 1) * 9.137) * 27.183;
            const hashKick = x - Math.floor(x);
            const staticSign = (i % 2 === 0 ? 1 : -1) * (hashKick > 0.18 ? 1 : -1);
            const driftPhase = ((Math.sin((i + 1) * 4.71) * 11.13) % 1 + 1) % 1;
            out.push({ depth, staticSign, driftPhase });
        }
        return out;
    }, [N]);
    /* ── Animation loop. Pure transform writes, no React state churn. */
    useHeroAnimationFrame(rootRef, ({ time, delta }) => {
        const live = liveRef.current;
        const reduced = live.reducedMotion;
        const w = live.W;
        const bandH = imageH / live.N;
        const inp = live.input;
        const targetX = inp && !reduced ? inp.x - 0.5 : 0;
        const targetY = inp && !reduced ? inp.y - 0.5 : 0;
        const k = 1 - Math.exp(-delta / 0.12); // ~120ms time constant
        smoothPointer.current.x += (targetX - smoothPointer.current.x) * k;
        smoothPointer.current.y += (targetY - smoothPointer.current.y) * k;
        const sx = smoothPointer.current.x;
        const sy = smoothPointer.current.y;
        // Settled stagger magnitude. maxOffsetFrac is the 0..0.4 slider; even at
        // the top end the word must still READ, so we scale by a modest fraction
        // of the hero width. At the 0.08 default this is ~30px — a clear editorial
        // stagger that keeps every glyph legible.
        const baseStatic = live.maxOffsetFrac * w * 0.28;
        const now = performance.now();
        const tSinceMount = (now - mountedAtRef.current) / 1000;
        const perBandStaggerSec = live.stagger * 0.18;
        for (let i = 0; i < live.N; i++) {
            const el = bandRefs.current[i];
            if (!el)
                continue;
            const band = bands[i];
            if (!band)
                continue;
            const settledX = band.staticSign * baseStatic * (0.55 + 0.45 * band.depth);
            let loadProgress = 1;
            if (!reduced) {
                const tBand = (tSinceMount - i * perBandStaggerSec) / live.duration;
                loadProgress = easeOutCubic(tBand);
            }
            const offStartX = band.staticSign * w * 1.15;
            const loadX = offStartX + (settledX - offStartX) * loadProgress;
            const drift = reduced
                ? 0
                : Math.sin(time * 0.5 + band.driftPhase * Math.PI * 2 + i * 0.7) *
                    (w * 0.004) *
                    (0.5 + 0.5 * band.depth);
            const depthGain = 1 + (band.depth - 0.5) * 2 * live.depthSpread;
            const parallaxX = sx * (w * 0.07) * live.parallaxStrength * depthGain;
            const parallaxY = sy * (bandH * 0.18) * live.parallaxStrength * depthGain;
            const z = (band.depth - 0.5) * 60 * live.depthSpread; // ±30 px when spread=1
            el.style.transform = `translate3d(${(loadX + drift + parallaxX).toFixed(2)}px, ${parallaxY.toFixed(2)}px, ${z.toFixed(2)}px)`;
            el.style.opacity = loadProgress.toFixed(3);
        }
    });
    /* ── Render ────────────────────────────────────────────────────── */
    const bandHeightPx = imageH / N;
    const stageBg = transparentBackground ? 'transparent' : bgColor;
    const [bgR, bgG, bgB] = parseHex(bgColor);
    const subtleVignette = transparentBackground
        ? 'transparent'
        : `radial-gradient(120% 80% at 50% 50%, rgba(${bgR},${bgG},${bgB},0) 55%, rgba(${Math.max(0, bgR - 18)},${Math.max(0, bgG - 18)},${Math.max(0, bgB - 18)},0.5) 100%)`;
    const ctaHandler = React.useMemo(() => makeClickHandler(onCTAClick), [onCTAClick]);
    const showCTA = typeof ctaLabel === 'string' && ctaLabel.trim().length > 0;
    const subText = typeof subheading === 'string' ? subheading.trim() : '';
    return (_jsxs(_Fragment, { children: [_jsxs("crazygl-stage", { style: {
                    position: 'absolute',
                    inset: 0,
                    zIndex: 0,
                    display: 'block',
                    overflow: 'hidden',
                    background: stageBg,
                }, children: [_jsx("div", { "aria-hidden": "true", className: "crazygl-kst-vignette", style: { background: subtleVignette } }), _jsx("div", { className: "crazygl-kst-stack", "aria-hidden": "true", 
                        // `headingY` is a vertical offset in viewport units (vh) from the
                        // centred default at top: 50%. The CSS rule applies
                        // `transform: translate(-50%, -50%)` to centre the stack; we
                        // compose an additional Y translation here.
                        style: {
                            width: `${W}px`,
                            height: `${imageH}px`,
                            transform: `translate(-50%, calc(-50% + ${Number(headingY) * 50}vh * -1))`,
                        }, children: bgImage
                            ? Array.from({ length: N }).map((_, i) => (_jsx("div", { ref: (el) => {
                                    bandRefs.current[i] = el;
                                }, className: "crazygl-kst-band", style: {
                                    height: `${bandHeightPx}px`,
                                    backgroundImage: `url(${bgImage})`,
                                    backgroundSize: `${W}px ${imageH}px`,
                                    backgroundPosition: `center -${i * bandHeightPx}px`,
                                    backgroundRepeat: 'no-repeat',
                                    opacity: 0,
                                } }, i)))
                            : null })] }), _jsx("crazygl-content", { style: {
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    zIndex: 1,
                    pointerEvents: 'none',
                    textAlign: 'center',
                }, children: _jsxs("div", { className: "crazygl-kst-content", style: {
                        // Push the copy block below the centred kinetic headline
                        // (which spans roughly ±imageH/2 around the stage centre).
                        transform: `translateY(calc(${imageH}px * 0.5 + 60px))`,
                    }, children: [_jsx("h1", { className: "crazygl-kst-sr-only", children: String(heading || '') }), subText ? (_jsx("p", { className: "crazygl-kst-sub", style: { color: textColor }, children: subText })) : null, showCTA ? (_jsxs("button", { type: "button", className: "crazygl-kst-cta", onClick: ctaHandler, style: { color: bgColor, background: textColor, borderColor: textColor }, children: [_jsx("span", { children: ctaLabel }), _jsx("span", { "aria-hidden": "true", children: "\u2192" })] })) : null] }) })] }));
}
export default function KineticSplitTypography(props) {
    return _jsx(CrazyGLWrapper, { hero: KineticSplitTypographyInner, metadata: metadata, ...props });
}
export { metadata };
