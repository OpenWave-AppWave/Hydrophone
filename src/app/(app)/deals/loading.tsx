import { Skeleton, SkeletonPage } from "@/components/skeleton";

/** Header, filters, then the board's columns. */
export default function Loading() {
  return (
    <SkeletonPage>
      <Skeleton className="h-8 w-56" />
      <Skeleton className="h-9 w-40" />
      <div className="flex gap-3 overflow-hidden">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-[calc(100dvh-20rem)] min-w-52 flex-1" />
        ))}
      </div>
    </SkeletonPage>
  );
}
