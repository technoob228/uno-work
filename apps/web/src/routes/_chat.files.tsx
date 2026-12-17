import { createFileRoute } from "@tanstack/react-router";
import { Loader2Icon } from "lucide-react";
import { lazy, Suspense } from "react";

import { parseFilesRouteSearch } from "../components/files/filesRouteSearch";
import { useFeatureFlag } from "../hooks/useFeatureFlags";

const LazyFilesView = lazy(() =>
  import("../components/files/FilesView").then((mod) => ({ default: mod.FilesView })),
);
const LazyUno2FilesView = lazy(() =>
  import("../components/files2/Uno2FilesView").then((mod) => ({ default: mod.Uno2FilesView })),
);

export const Route = createFileRoute("/_chat/files")({
  validateSearch: (search) => parseFilesRouteSearch(search),
  component: FilesRouteView,
});

function FilesLoadingFallback() {
  return (
    <div className="flex h-dvh w-full items-center justify-center bg-background text-muted-foreground">
      <Loader2Icon className="size-5 animate-spin" />
    </div>
  );
}

// Work 2.0: Files is the person's (projects, Uno Drive, docs), Finder-like;
// a computer's folders are one of its places. Without the flag, v1 as it was.
// Both views are lazy-split so neither enters the main boot bundle and only
// the active version is ever loaded.
function FilesRouteView() {
  const v2 = useFeatureFlag("unoWorkV2");
  return (
    <Suspense fallback={<FilesLoadingFallback />}>
      {v2 ? <LazyUno2FilesView /> : <LazyFilesView />}
    </Suspense>
  );
}
