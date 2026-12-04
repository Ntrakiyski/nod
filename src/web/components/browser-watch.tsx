import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { X } from 'lucide-react';
import type { Task } from '../../shared/contracts';
import { ApiError, apiStream } from '../lib/api';
import { browserFrames } from '../lib/browser-frames';
import { readUiPreference, writeUiPreference } from '../lib/ui-preferences';
import { BrandMark } from './brand';
import { Button, Loading } from './ui';

type WatchedTask = Pick<Task, 'id' | 'title'>;
const TaskBrowser = createContext<{
  taskId?: string;
  toggle(task: WatchedTask): void;
} | null>(null);

export const useTaskBrowser = () => useContext(TaskBrowser);

export function TaskBrowserArea({
  path,
  tasks,
  children,
}: {
  path: string;
  tasks?: Task[];
  children: ReactNode;
}) {
  const [selected, setSelected] = useState<{ path: string; task: WatchedTask }>();
  const task = selected?.path === path ? selected.task : undefined;
  const current = task && tasks?.find((item) => item.id === task.id);
  const watching = current && current.status !== 'working' ? undefined : task;
  useEffect(() => {
    if (selected && !watching) setSelected(undefined);
  }, [selected, watching]);
  return (
    <TaskBrowser.Provider
      value={{
        taskId: watching?.id,
        toggle: (next) => setSelected(watching?.id === next.id ? undefined : { path, task: next }),
      }}
    >
      <div className="workspace-body">
        {children}
        {watching && (
          <BrowserWatchPanel task={current ?? watching} onClose={() => setSelected(undefined)} />
        )}
      </div>
    </TaskBrowser.Provider>
  );
}

function BrowserWatchPanel({ task, onClose }: { task: WatchedTask; onClose(): void }) {
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const [available, setAvailable] = useState(0);
  const [preferred, setPreferred] = useState(() => {
    const saved = Number(readUiPreference('nod.browser-watch-width'));
    return saved > 0 && Number.isFinite(saved) ? saved : 560;
  });
  useEffect(() => {
    const workspace = panel.current?.parentElement;
    if (!workspace) return;
    const measure = () => setAvailable(workspace.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    measure();
    return () => observer.disconnect();
  }, []);
  const minimum = available ? Math.min(320, Math.round(available / 2)) : 320;
  const maximum = available ? Math.max(minimum, Math.round(available / 2), available - 340) : 960;
  const clamp = (width: number) => Math.min(maximum, Math.max(minimum, Math.round(width)));
  const width = clamp(preferred);
  const save = (next: number) => {
    setPreferred(next);
    writeUiPreference('nod.browser-watch-width', String(next));
  };
  return (
    <aside
      ref={panel}
      className="browser-watch-panel"
      style={{ '--browser-watch-width': width + 'px' } as CSSProperties}
      data-analytics-private
    >
      <div
        className="browser-watch-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize browser"
        aria-valuemin={minimum}
        aria-valuemax={maximum}
        aria-valuenow={width}
        tabIndex={0}
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return;
          event.preventDefault();
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { pointerId: event.pointerId, x: event.clientX, width };
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (start?.pointerId === event.pointerId)
            setPreferred(clamp(start.width + start.x - event.clientX));
        }}
        onPointerUp={(event) => {
          const start = drag.current;
          if (start?.pointerId !== event.pointerId) return;
          drag.current = null;
          save(clamp(start.width + start.x - event.clientX));
        }}
        onLostPointerCapture={(event) => {
          if (drag.current?.pointerId === event.pointerId) drag.current = null;
        }}
        onKeyDown={(event) => {
          const offset = { ArrowLeft: 24, ArrowRight: -24 }[event.key];
          if (offset === undefined) return;
          event.preventDefault();
          save(clamp(width + offset));
        }}
      />
      <BrowserWatch key={task.id} taskId={task.id} title={task.title} onClose={onClose} />
    </aside>
  );
}

function BrowserWatch({
  taskId,
  title,
  onClose,
}: {
  taskId: string;
  title: string;
  onClose(): void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [frame, setFrame] = useState('');
  const [shown, setShown] = useState(false);
  const [withheld, setWithheld] = useState(false);
  const [ended, setEnded] = useState('');
  const imageLoad = useRef<{ url: string; finish: (error?: unknown) => void } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let current = '';
    const release = () => {
      if (imageLoad.current?.url === current) imageLoad.current = null;
      if (current) URL.revokeObjectURL(current);
      current = '';
    };
    setFrame('');
    setShown(false);
    setWithheld(false);
    setEnded('');
    void apiStream(
      `/api/browser-watch/stream?taskId=${encodeURIComponent(taskId)}`,
      { signal: controller.signal },
      (body, signal) =>
        browserFrames(
          body,
          (bytes) => {
            signal?.throwIfAborted();
            if (!bytes.length) {
              release();
              setFrame('');
              setShown(false);
              setWithheld(true);
              return;
            }
            return new Promise<void>((resolve, reject) => {
              const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
              release();
              current = url;
              const finish = (error?: unknown) => {
                window.clearTimeout(timeout);
                signal?.removeEventListener('abort', abort);
                if (imageLoad.current?.url === url) imageLoad.current = null;
                if (error) reject(error);
                else resolve();
              };
              const abort = () => finish(signal?.reason);
              const timeout = window.setTimeout(
                () => finish(new Error('The browser frame did not load.')),
                10_000,
              );
              imageLoad.current = { url, finish };
              signal?.addEventListener('abort', abort, { once: true });
              setFrame(url);
            });
          },
          true,
        ),
    )
      .catch((reason) => {
        if (controller.signal.aborted) return;
        setFrame('');
        setShown(false);
        setWithheld(false);
        setEnded(reason instanceof ApiError ? reason.message : 'The browser view ended.');
      })
      .finally(release);
    return () => {
      controller.abort();
      release();
    };
  }, [taskId, attempt]);
  return (
    <div
      className="browser-handoff browser-watch"
      role="region"
      aria-label={`Browser for ${title}`}
    >
      <div className="browser-handoff-header">
        <BrandMark small />
        <span className="browser-handoff-title">
          <span>{title}</span>
        </span>
        <span className="browser-handoff-state" role="status" aria-live="polite">
          {ended ? 'Not showing' : withheld ? 'Hidden' : shown ? 'Nod has control' : 'Opening…'}
        </span>
        <Button variant="ghost" size="sm" aria-label="Close browser" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </Button>
      </div>
      <div className="browser-handoff-screen">
        {frame && !ended && (
          <img
            src={frame}
            alt={`Nod's browser for ${title}`}
            draggable={false}
            hidden={!shown}
            onLoad={(event) => {
              if (imageLoad.current?.url !== event.currentTarget.src) return;
              setShown(true);
              setWithheld(false);
              imageLoad.current.finish();
            }}
            onError={(event) => {
              if (imageLoad.current?.url !== event.currentTarget.src) return;
              imageLoad.current.finish(new Error('The browser frame could not load.'));
            }}
          />
        )}
        {ended ? (
          <div className="browser-handoff-recovery">
            <p>{ended}</p>
            <Button variant="outline" size="sm" onClick={() => setAttempt((value) => value + 1)}>
              Watch again
            </Button>
          </div>
        ) : withheld && !shown ? (
          <div className="browser-handoff-recovery">
            <p>
              This page has details Nod entered privately, so it stays hidden. The view comes back
              when the page changes.
            </p>
          </div>
        ) : (
          !shown && <Loading label="Opening Nod's browser…" />
        )}
      </div>
      <div className="browser-handoff-bar">
        <span>
          {ended
            ? 'The browser view has ended.'
            : "You're watching. Nod keeps control of this page."}
        </span>
      </div>
    </div>
  );
}
