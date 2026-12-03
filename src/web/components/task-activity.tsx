import Markdown from 'react-markdown';
import type { TaskDetail } from '../../shared/contracts';
import { usePageData } from '../hooks/use-page-data';
import { CircleAlert } from './icons';
import { Loading, Notice } from './ui';

export function TaskActivity({ id }: { id: string }) {
  const data = usePageData<TaskDetail>(`/api/tasks/${id}`);
  if (data.error) return <Notice>Could not load activity. {data.error}</Notice>;
  if (!data.data) return <Loading label="Loading activity…" />;
  if (!data.data.events.length) return <p>No recorded activity yet.</p>;
  const rows: Array<TaskDetail['events'][number] & { count: number }> = [];
  for (const event of data.data.events) {
    const last = rows.at(-1);
    if (
      last &&
      event.type !== 'message' &&
      event.type !== 'step' &&
      last.type === event.type &&
      last.summary === event.summary &&
      last.site === event.site &&
      last.parentRunId === event.parentRunId
    )
      last.count++;
    else rows.push({ ...event, count: 1 });
  }
  return (
    <ol className="task-activity" role="list">
      {rows.map((event) => (
        <li
          key={event.id}
          data-kind={event.type === 'message' || event.type === 'step' ? event.type : 'tool'}
          data-helper={Boolean(event.parentRunId)}
        >
          {event.type === 'message' || event.type === 'step' ? (
            <Markdown allowedElements={[]} unwrapDisallowed>
              {event.summary}
            </Markdown>
          ) : (
            <span>
              {event.type === 'tool_failed' && (
                <CircleAlert size={14} aria-label="Failed" className="task-activity-failed" />
              )}
              {event.parentRunId ? 'Helper · ' : ''}
              {event.summary}
              {event.site ? ` · ${event.site}` : ''}
              {event.count > 1 ? ` ×${event.count}` : ''}
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}
