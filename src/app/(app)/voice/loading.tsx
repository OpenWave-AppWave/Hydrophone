import { Skeleton, SkeletonPage } from "@/components/skeleton";

/** Header, then voice notes. */
export default function Loading() {
  return (
    <SkeletonPage>
      <Skeleton className="h-8 w-56" />
      <Skeleton className="h-64 w-full" />
    </SkeletonPage>
  );
}
