import { useEffect, useState } from "react";
import NetInfo from "@react-native-community/netinfo";

interface NetworkState {
  /** True only when we KNOW we're offline — unknown (null) counts as online
   *  so the banner never flashes during startup. */
  isOffline: boolean;
}

export function useNetwork(): NetworkState {
  const [isOffline, setIsOffline] = useState(false);

  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      setIsOffline(state.isConnected === false);
    });
    return unsubscribe;
  }, []);

  return { isOffline };
}
