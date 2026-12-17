import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/** Header, the add form, filters, then the table. */
export default function Loading() {
  return (
    <SkeletonPage>
      <Skeleton className="h-8 w-56" />
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-9 w-full sm:w-96" />
      <SkeletonTable rows={8} cols={5} />
    </SkeletonPage>
  );
}
