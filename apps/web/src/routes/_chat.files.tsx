import { createFileRoute } from "@tanstack/react-router";

import { FilesView } from "../components/files/FilesView";
import { parseFilesRouteSearch } from "../components/files/filesRouteSearch";
import { Uno2FilesView } from "../components/files2/Uno2FilesView";
import { useFeatureFlag } from "../hooks/useFeatureFlags";

export const Route = createFileRoute("/_chat/files")({
  validateSearch: (search) => parseFilesRouteSearch(search),
  component: FilesRouteView,
});

// Work 2.0: Files is the person's (projects, Uno Drive, docs), Finder-like;
// a computer's folders are one of its places. Without the flag, v1 as it was.
function FilesRouteView() {
  const v2 = useFeatureFlag("unoWorkV2");
  return v2 ? <Uno2FilesView /> : <FilesView />;
}
