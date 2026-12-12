import { useLite } from "../lib/lite";
import { ArrowRightIcon, CaretLeftIcon, CaretRightIcon, PlayIcon, StarIcon } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { posterSrc, type LibraryItem } from "../api/posters";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

export function LibrarySpotlight({ items, onOpen }: {
  items: LibraryItem[];
  onOpen: (item: LibraryItem) => void;
}) {
  const lite = useLite();
  const root = useRef<HTMLElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const direction = useRef(1);
  const [path, setPath] = useState("");
  const index = Math.max(0, items.findIndex(item => item.path === path));
  const item = items[index];
  const shift = (step: number) => {
    direction.current = Math.sign(step);
    setPath(items[(index + step + items.length) % items.length].path);
  };

  useLayoutEffect(() => {
    const el = root.current;
    if (lite || !el || typeof matchMedia === "undefined") return;
    gsap.registerPlugin(ScrollTrigger);
    const media = gsap.matchMedia();
    media.add({ mobile: "(max-width: 639px)", desktop: "(min-width: 640px)", reduce: "(prefers-reduced-motion: reduce)" }, context => {
      if (context.conditions?.reduce) return;
      const mm = context.conditions?.mobile;
      const plane = el.querySelector(".cinema-plane");
      gsap.timeline({ scrollTrigger: { trigger: el, start: "top 64px", end: "bottom top", scrub: true } })
        .to(plane, { yPercent: mm ? 6 : -10, scale: 1.045, ease: "none" }, 0)
        .to(el.querySelector(".cinema-copy"), { yPercent: -9, ease: "none" }, 0);
    });
    return () => media.revert();
  }, [lite]);

  useLayoutEffect(() => {
    if (lite || !root.current || !window.matchMedia || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = gsap.context(() => {
      const d = direction.current;
      gsap.timeline({ defaults: { ease: "power3.out" } })
        .from(".cinema-frame", { scale: 1.12, xPercent: d * 4, opacity: 0.35, duration: 0.78 })
        .from(".cinema-line", { y: 18, x: d * 10, opacity: 0, stagger: 0.045, duration: 0.46 }, 0.035);
    }, root);
    return () => ctx.revert();
  }, [item.path, lite]);

  useEffect(() => {
    if (lite || !window.matchMedia || !document.fonts) return;
    let alive = true;
    void document.fonts.ready.then(() => { if (alive) ScrollTrigger.refresh(); });
    return () => { alive = false; };
  }, [lite]);

  return (
    <section ref={root} aria-label="片库精选" aria-roledescription="轮播" className="cinema-stage tile relative isolate flex items-end overflow-hidden bg-stage text-white"
      onKeyDown={event => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        shift(event.key === "ArrowRight" ? 1 : -1);
      }}
      onTouchStart={e => {
        const finger = e.touches[0];
        touch.current = e.touches.length === 1 ? { x: finger.clientX, y: finger.clientY } : null;
      }}
      onTouchCancel={() => { touch.current = null; }}
      onTouchEnd={e => {
        const start = touch.current;
        touch.current = null;
        if (!start || items.length < 2) return;
        const dx = e.changedTouches[0].clientX - start.x;
        if (Math.abs(dx) > Math.max(48, Math.abs(e.changedTouches[0].clientY - start.y) * 1.5)) shift(dx < 0 ? 1 : -1);
      }}>
      <div className="cinema-plane pointer-events-none absolute inset-x-0 -top-[10%] -bottom-[8%] sm:-top-[3%] sm:-bottom-[15%] -z-20">
        <picture key={item.path} className="cinema-frame block size-full">
          <source media="(max-width:639px)" srcSet={posterSrc(item.backdrop || item.poster, "w780")} />
          <img src={posterSrc(item.backdrop || item.poster)} alt="" fetchPriority="high" decoding="async"
            className="thumb size-full object-cover object-center sm:object-[center_12%]" onLoad={() => { if (!lite && typeof window.matchMedia === "function") ScrollTrigger.refresh(); }}
            onError={e => {
              const img = e.currentTarget;
              img.parentElement?.querySelector("source")?.removeAttribute("srcset");
              if (item.poster && !img.dataset.fallback) {
                img.dataset.fallback = "true";
                img.src = posterSrc(item.poster, "w500");
              } else img.hidden = true;
            }} />
        </picture>
      </div>
      <div className="cinema-copy min-w-0">
        <div aria-live="polite" aria-atomic="true" key={item.path}>
          <div className="cinema-line flex items-center gap-3 text-sm font-medium tabular">
            <span className="flex items-center gap-2 text-accent"><span className="h-0.5 w-5 bg-current" />片库精选</span>
            {item.year || null}
            {item.rating ? <span className="inline-flex items-center gap-1"><StarIcon weight="fill" className="text-accent" />{item.rating.toFixed(1)}</span> : null}
            <span className="truncate">{item.genres?.slice(0, 2).join(" · ")}</span>
          </div>
          <h2 className="cinema-line mt-3 line-clamp-2 text-[clamp(32px,4.6vw,68px)] font-semibold leading-[1.14] tracking-[-0.04em] [overflow-wrap:anywhere]">{item.title}</h2>
          {item.overview && <p className="cinema-line mt-3 line-clamp-2 max-w-[48ch] text-[15px] leading-relaxed text-white/85 max-sm:hidden">{item.overview}</p>}
        </div>
        <button className="btn btn-primary mt-5 h-11 px-5 text-sm sm:h-12" onClick={() => onOpen(item)}>
          {item.file ? <><PlayIcon weight="fill" />立即播放</> : <>查看详情<ArrowRightIcon weight="bold" /></>}
        </button>
      </div>
      {items.length > 1 && <div className="cinema-controls absolute flex items-center gap-2">
        <div className="mr-3 flex items-center max-sm:hidden">
          {items.map((it, i) => <button key={it.path} className="group grid h-11 w-8 items-center px-0.5" aria-label={`精选影片 ${i + 1}`} aria-pressed={index === i} onClick={() => shift(i - index)}>
            <span className="relative h-[3px] overflow-hidden rounded-full bg-white/40 group-hover:bg-white/70"><span className={`absolute inset-0 bg-accent motion-safe:transition-transform motion-safe:duration-500 ${i === index ? "scale-x-100" : "scale-x-0"}`} /></span>
          </button>)}
        </div>
        <span className="mr-1 text-sm tabular sm:hidden">{index + 1} / {items.length}</span>
        <button aria-label="上一部精选" className="grid size-11 place-items-center rounded-full bg-black/35 ring-1 ring-inset ring-white/30 hover:bg-white/20 active:scale-95" onClick={() => shift(-1)}><CaretLeftIcon size={19} /></button>
        <button aria-label="下一部精选" className="grid size-11 place-items-center rounded-full bg-black/35 ring-1 ring-inset ring-white/30 hover:bg-white/20 active:scale-95" onClick={() => shift(1)}><CaretRightIcon size={19} /></button>
      </div>}
    </section>
  );
}
