import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/** Header, search field, then the table. */
export default function Loading() {
  return (
    <SkeletonPage>
      <Skeleton className="h-8 w-56" />
      <Skeleton className="h-9 w-full sm:w-80" />
      <SkeletonTable rows={8} cols={5} />
    </SkeletonPage>
  );
}
