import type { PlaceResult } from "~/map-constants";
import { createRef } from "react";

import { ZustandStore } from "@acme/shared/common/classes";

const initialState = {
  text: "",
  placesResults: [] as PlaceResult[],
  shouldShowResults: false,
  searchBarFocused: false,
  searchBarRef: createRef<HTMLInputElement>(),
};

export const searchStore = new ZustandStore({
  initialState,
  persistOptions: {
    name: "search-store",
    version: 1,
    persistedKeys: [],
    getStorage: () => localStorage,
  },
});
