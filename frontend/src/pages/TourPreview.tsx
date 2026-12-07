import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Activity, ChevronLeft, ChevronRight, Layers, LayoutDashboard, ListTodo, Repeat, ShieldCheck, Workflow, X } from 'lucide-react';
import api from '../lib/api';
import { useAuth } from '../context/AuthContext';

interface TourPerson {
  name: string;
  title?: string;
  contribution?: string;
  comment?: string;
  image?: string;
}

interface TourStep {
  title: string;
  body: string;
  image?: string;
}

interface TourDoc {
  enabled: boolean;
  showEveryLogin: boolean;
  authors?: TourPerson[];
  author?: TourPerson;
  mentor?: TourPerson;
  guidance?: TourPerson;
  team?: { name: string; contribution?: string; comment?: string; image?: string };
  members?: TourPerson[];
  steps?: TourStep[];
  screensaver?: { name?: string; custom?: boolean; updatedAt?: number };
}

interface Slide {
  kicker: string;
  title: string;
  subtitle?: string;
  contribution?: string;
  body?: string;
  image?: string;
  target?: string;
  kind?: 'intro';
}

const SCREEN_ROUTES: Record<string, string> = {
  Dashboard: '/dashboard',
  'Reco and Healing': '/order-clearance',
  'Transaction repush': '/transaction-repush',
  AUTOMATION: '/automation',
  SANITY: '/sanity',
  'Solace Health': '/solace',
  'UDP Pendency': '/udp-pendency',
};

const SCREEN_ICONS: Record<string, typeof LayoutDashboard> = {
  '/dashboard': LayoutDashboard,
  '/order-clearance': Layers,
  '/transaction-repush': Repeat,
  '/automation': Workflow,
  '/sanity': ShieldCheck,
  '/solace': Activity,
  '/udp-pendency': ListTodo,
};

function filled(person?: TourPerson | null) {
  if (!person) return false;
  return Boolean(person.name || person.contribution || person.comment || person.image);
}

function personSlide(kicker: string, person: TourPerson): Slide {
  return {
    kicker,
    title: person.name || kicker,
    subtitle: person.title || '',
    contribution: person.contribution || '',
    body: person.comment || '',
    image: person.image || '',
  };
}

function slidesOf(tour: TourDoc): Slide[] {
  const slides: Slide[] = [
    {
      kind: 'intro',
      kicker: 'UDP PLATFORM',
      title: 'Amdocs2026',
    },
  ];
  const team = tour.team;
  if (team && (team.name || team.contribution || team.comment || team.image)) {
    slides.push({
      kicker: 'Team',
      title: team.name || 'Team',
      contribution: team.contribution || '',
      body: team.comment || '',
      image: team.image || '',
    });
  }
  (tour.members || []).filter(filled).forEach((member) => slides.push(personSlide('Team member', member)));
  if (filled(tour.mentor)) slides.push(personSlide('Mentor', tour.mentor as TourPerson));
  if (filled(tour.guidance)) slides.push(personSlide('Guidance', tour.guidance as TourPerson));
  const authors = (tour.authors && tour.authors.length ? tour.authors : tour.author ? [tour.author] : []).filter(filled);
  authors.forEach((author) => slides.push(personSlide('Creator', author)));
  (tour.steps || []).forEach((step) => {
    if (!step.title && !step.body && !step.image) return;
    slides.push({
      kicker: 'Dashboard',
      title: step.title || 'Dashboard',
      body: step.body || '',
      image: step.image || '',
      target: SCREEN_ROUTES[step.title] || '',
    });
  });
  return slides;
}

function ScreensaverIntro({
  src,
  label,
  countLabel,
  onClose,
  controls,
}: {
  src: string;
  label: string;
  countLabel: string;
  onClose: () => void;
  controls: ReactNode;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = true;
    video.play().catch(() => undefined);
  }, []);
  return (
    <div className="fixed inset-0 z-[80] flex items-stretch bg-black p-3 pl-16">
      <article className="tour-slide-up relative h-full w-full overflow-hidden rounded-3xl bg-black">
        <video
          ref={videoRef}
          className="absolute inset-0 h-full w-full bg-black object-contain"
          key={src}
          src={src}
          autoPlay
          loop
          muted
          playsInline
        />
        <div className="absolute left-5 right-5 top-4 flex items-center justify-between text-white/80">
          <div className="text-[11px] font-semibold uppercase tracking-[0.22em]">{label}</div>
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-white px-2.5 py-1 text-[11px] font-bold text-slate-900">{countLabel}</span>
            <button className="text-white/70 hover:text-white" onClick={onClose} title="Close">
              <X size={16} />
            </button>
          </div>
        </div>
        <div className="absolute bottom-4 left-6 right-6">{controls}</div>
      </article>
    </div>
  );
}

function initialsOf(name: string) {
  return (name || '?')
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
}

function Spotlight({ rect }: { rect: DOMRect }) {
  const pad = 8;
  const top = Math.max(0, rect.top - pad);
  const left = Math.max(0, rect.left - pad);
  const width = rect.width + pad * 2;
  const height = rect.height + pad * 2;
  const shade = 'fixed z-[80] bg-slate-950/62';
  return (
    <>
      <div className={shade} style={{ top: 0, left: 0, right: 0, height: top }} />
      <div className={shade} style={{ top, left: 0, width: left, height }} />
      <div className={shade} style={{ top, left: left + width, right: 0, height }} />
      <div className={shade} style={{ top: top + height, left: 0, right: 0, bottom: 0 }} />
      <div
        className="fixed z-[81] rounded-full pointer-events-none"
        style={{
          top,
          left,
          width,
          height,
          boxShadow: '0 0 0 2px #fff, 0 0 0 7px rgba(230,0,35,0.45), 0 0 32px 8px rgba(255,111,0,0.55)',
        }}
      />
      <div
        className="fixed z-[82] rounded-full bg-white pointer-events-none"
        style={{ top: top + height + 8, left: left + width / 2 - 6, width: 12, height: 12, boxShadow: '0 0 0 5px rgba(255,255,255,0.28)' }}
      />
    </>
  );
}

export default function TourPreview() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const indexRef = useRef(0);
  const lockRef = useRef(0);
  const [open, setOpen] = useState(false);
  const [tour, setTour] = useState<TourDoc | null>(null);
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [missing, setMissing] = useState(false);
  const [hideNext, setHideNext] = useState(false);

  const slides = useMemo(() => (tour ? slidesOf(tour) : []), [tour]);
  const slide = slides[index];
  const last = slides.length > 0 && index >= slides.length - 1;

  useEffect(() => {
    indexRef.current = index;
  }, [index]);

  const begin = (data: TourDoc) => {
    if (data?.enabled === false) return;
    setTour(data);
    setIndex(0);
    setHideNext(false);
    setOpen(true);
  };

  useEffect(() => {
    if (!user) return;
    const load = (fromLogin: boolean) => {
      api
        .get<TourDoc>('/settings/tour')
        .then((response) => {
          const data = response.data;
          const hideKey = `udp_tour_hide_${user.id}`;
          if (fromLogin && data?.showEveryLogin === false && localStorage.getItem(hideKey) === '1') return;
          begin(data);
        })
        .catch(() => setOpen(false));
    };
    if (sessionStorage.getItem('udp_tour_after_login') === '1') {
      sessionStorage.removeItem('udp_tour_after_login');
      load(true);
    }
    const replay = () => load(false);
    window.addEventListener('udp-open-tour', replay);
    return () => window.removeEventListener('udp-open-tour', replay);
  }, [user]);

  const close = () => {
    const hideKey = user ? `udp_tour_hide_${user.id}` : '';
    if (hideKey && tour && tour.showEveryLogin === false) {
      if (hideNext) localStorage.setItem(hideKey, '1');
      else localStorage.removeItem(hideKey);
    }
    setOpen(false);
  };

  const move = (step: number) => {
    const now = Date.now();
    if (now < lockRef.current) return;
    const count = slides.length;
    if (!count) return;
    const current = indexRef.current;
    const next = Math.min(count - 1, Math.max(0, current + step));
    if (next === current) return;
    lockRef.current = now + 420;
    setIndex(next);
  };

  useEffect(() => {
    if (!open || !slide?.target) {
      setRect(null);
      setMissing(false);
      return;
    }
    if (location.pathname !== slide.target) {
      setMissing(false);
      navigate(slide.target);
      return;
    }
    const measure = () => {
      const el = document.querySelector(`[data-tour="${slide.target}"]`);
      setMissing(!el);
      setRect(el ? el.getBoundingClientRect() : null);
    };
    measure();
    const timer = window.setTimeout(measure, 80);
    window.addEventListener('resize', measure);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', measure);
    };
  }, [open, slide?.target, location.pathname, navigate]);

  useEffect(() => {
    if (!open) return;
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) < 4) return;
      event.preventDefault();
      move(event.deltaY > 0 ? 1 : -1);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
      else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') move(1);
      else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') move(-1);
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, slides.length, tour, hideNext, user]);

  if (!open || !slide) return null;

  const countLabel = `${index + 1} / ${slides.length}`;
  const Icon = (slide.target && SCREEN_ICONS[slide.target]) || LayoutDashboard;

  const rail = (
    <div className="fixed left-4 top-1/2 -translate-y-1/2 z-[90] flex flex-col gap-1.5 max-h-[70vh] overflow-y-auto pretty-scroll pr-1">
      {slides.map((item, dot) => (
        <button
          key={`${item.kicker}-${item.title}-${dot}`}
          className={`h-8 w-8 rounded-full text-xs font-bold shadow ${
            dot === index ? 'bg-white text-slate-900' : 'bg-white/20 text-white hover:bg-white/35'
          }`}
          onClick={() => {
            if (dot === index) return;
            setIndex(dot);
          }}
          title={item.title}
        >
          {dot + 1}
        </button>
      ))}
    </div>
  );

  const controls = (
    <div className="mt-5 flex items-center gap-2">
      <button className="btn-secondary !bg-white/15 !text-white !border-white/20" disabled={index === 0} onClick={() => move(-1)}>
        <ChevronLeft size={14} /> Back
      </button>
      {tour && tour.showEveryLogin === false ? (
        <label className="inline-flex items-center gap-1.5 text-[11px] text-white/80">
          <input type="checkbox" checked={hideNext} onChange={(event) => setHideNext(event.target.checked)} />
          Don't show after login
        </label>
      ) : null}
      {last ? (
        <button className="btn-primary ml-auto" onClick={close}>
          Done <ChevronRight size={14} />
        </button>
      ) : (
        <button className="btn-primary ml-auto" onClick={() => move(1)}>
          Next <ChevronRight size={14} />
        </button>
      )}
    </div>
  );

  if (slide.target && !missing && !rect) {
    return <div className="fixed inset-0 z-[80] bg-slate-950/60">{rail}</div>;
  }

  if (slide.target && rect) {
    const cardWidth = 360;
    const left = Math.max(16, Math.min(rect.left + rect.width / 2 - cardWidth / 2, window.innerWidth - cardWidth - 16));
    const top = Math.min(rect.bottom + 28, window.innerHeight - 220);
    return (
      <div className="fixed inset-0 z-[80]">
        <Spotlight rect={rect} />
        {rail}
        <div
          className="fixed z-[88] tour-slide-up bg-white rounded-2xl shadow-2xl p-4"
          style={{ top, left, width: cardWidth }}
          key={index}
        >
          <div className="flex items-start gap-3">
            <div
              className="h-11 w-11 rounded-xl text-white flex items-center justify-center shrink-0"
              style={{ background: 'linear-gradient(135deg, #e60023, #7c3aed)' }}
            >
              <Icon size={18} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-base font-bold text-slate-900 leading-tight">{slide.title}</h3>
                <span className="shrink-0 text-[11px] font-bold text-rose-700 bg-rose-100 rounded-full px-2 py-0.5">{countLabel}</span>
              </div>
              {slide.body ? <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">{slide.body}</p> : null}
            </div>
            <button className="text-slate-400 hover:text-slate-700" onClick={close} title="Close">
              <X size={16} />
            </button>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <button className="btn-secondary" disabled={index === 0} onClick={() => move(-1)}>
              <ChevronLeft size={14} /> Back
            </button>
            {last ? (
              <button className="btn-primary ml-auto" onClick={close}>
                Done
              </button>
            ) : (
              <button className="btn-primary ml-auto" onClick={() => move(1)}>
                Next <ChevronRight size={14} />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (slide.kind === 'intro') {
    return (
      <>
        {rail}
        <ScreensaverIntro
          src={`/api/settings/tour/screensaver?v=${tour?.screensaver?.updatedAt || 0}&token=${encodeURIComponent(localStorage.getItem('udp_token') || '')}`}
          label={tour?.screensaver?.name || 'Amdocs2026.scr'}
          countLabel={countLabel}
          onClose={close}
          controls={controls}
        />
      </>
    );
  }

  return (
    <div className="fixed inset-0 z-[80] bg-slate-950/60 flex items-stretch p-3 pl-16">
      {rail}
      <article
        key={index}
        className="tour-slide-up w-full h-full rounded-3xl overflow-hidden shadow-[0_0_0_1px_rgba(255,255,255,0.18),0_30px_80px_rgba(0,0,0,0.45),0_0_48px_rgba(230,0,35,0.35)] flex"
        style={{ background: 'linear-gradient(145deg, #2a0836 0%, #7a1840 46%, #c2410c 100%)' }}
      >
        <div className="flex-1 min-w-0 p-8 text-white flex flex-col">
          <div className="flex items-center justify-between gap-3">
            <div className="text-[11px] font-semibold uppercase tracking-[0.22em] text-white/70">{slide.kicker}</div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-bold bg-white text-rose-700 rounded-full px-2.5 py-1">{countLabel}</span>
              <button className="text-white/70 hover:text-white" onClick={close} title="Close">
                <X size={16} />
              </button>
            </div>
          </div>
          <h2 className="text-5xl font-bold tracking-tight mt-8">{slide.title}</h2>
          {slide.subtitle ? <div className="text-base text-white/75 mt-2">{slide.subtitle}</div> : null}
          <div className="mt-5 overflow-y-auto pretty-scroll min-h-0 pr-1">
            {slide.contribution ? <p className="text-lg leading-relaxed text-white/95 whitespace-pre-wrap">{slide.contribution}</p> : null}
            {slide.body ? <p className={`text-lg leading-relaxed text-white/80 whitespace-pre-wrap ${slide.contribution ? 'mt-4' : ''}`}>{slide.body}</p> : null}
          </div>
          {controls}
        </div>
        {slide.image ? (
          <div className="hidden sm:block w-1/2 relative">
            <img src={slide.image} alt={slide.title} className="absolute inset-0 h-full w-full object-cover" />
          </div>
        ) : (
          <div className="hidden sm:flex w-[34%] items-center justify-center">
            <div className="h-36 w-36 rounded-3xl bg-white/15 text-white text-4xl font-bold flex items-center justify-center">
              {initialsOf(slide.title)}
            </div>
          </div>
        )}
      </article>
    </div>
  );
}
