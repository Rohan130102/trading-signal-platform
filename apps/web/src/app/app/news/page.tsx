'use client';

import type { AnnouncementsPage, AnnouncementView } from '@signaldesk/domain';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { EyeOff, Megaphone } from 'lucide-react';
import { useMemo } from 'react';
import { toast } from 'sonner';
import { AnnouncementCard } from '@/components/announcement-card';
import { Button, EmptyState, ErrorState, Loading, PageHeader } from '@/components/ui';
import { api, queryString } from '@/lib/api';

/** Announcements from the desk, as on the phone's News tab. Pinned ones stay on top. */
export default function NewsPage() {
  const client = useQueryClient();
  const board = useInfiniteQuery({
    queryKey: ['announcements'],
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      api.get<AnnouncementsPage>(`/announcements${queryString({ page: pageParam, pageSize: 20 })}`),
    getNextPageParam: (last) => (last.page * last.pageSize < last.total ? last.page + 1 : undefined),
    staleTime: 30_000,
  });
  const items = useMemo(() => board.data?.pages.flatMap((p) => p.announcements) ?? [], [board.data]);

  const hide = async (item: AnnouncementView) => {
    try {
      await api.post('/me/hidden', { type: 'ANNOUNCEMENT', id: item.id });
      await client.invalidateQueries({ queryKey: ['announcements'] });
      toast('Announcement hidden', {
        action: {
          label: 'Undo',
          onClick: () =>
            void api
              .delete(`/me/hidden/ANNOUNCEMENT/${item.id}`)
              .then(() => client.invalidateQueries({ queryKey: ['announcements'] })),
        },
      });
    } catch (error) {
      toast.error((error as Error).message);
    }
  };

  return (
    <>
      <PageHeader title="News" description="Announcements from the desk. Pinned ones stay on top." />
      {board.isPending && <Loading rows={2} label="Loading announcements" />}
      {board.isError && <ErrorState error={board.error} onRetry={() => void board.refetch()} />}
      {board.isSuccess && items.length === 0 && (
        <EmptyState icon={<Megaphone className="size-5" aria-hidden />} title="No announcements yet">
          New announcements will appear here.
        </EmptyState>
      )}
      <div className="mx-auto flex max-w-2xl flex-col gap-3">
        {items.map((item) => (
          <AnnouncementCard
            key={item.id}
            item={item}
            action={
              <Button
                variant="ghost"
                size="sm"
                className="-mr-2 -mt-1 text-muted max-md:min-h-11"
                onClick={() => void hide(item)}
                aria-label={`Hide “${item.title}”`}
              >
                <EyeOff className="size-4" aria-hidden />
                <span className="max-sm:sr-only">Hide</span>
              </Button>
            }
          />
        ))}
      </div>
      {board.hasNextPage && (
        <div className="mt-4 text-center">
          <Button onClick={() => void board.fetchNextPage()} loading={board.isFetchingNextPage}>
            Show older
          </Button>
        </div>
      )}
    </>
  );
}
