import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createWSClient, httpBatchLink, splitLink, wsLink } from "@trpc/client";
import { createTRPCReact } from "@trpc/react-query";
import { ReactNode, createContext, useContext, useEffect, useRef, useState } from "react";
import type { AppRouter } from "../../../server/src/server";
import { readLocalStorageValue } from "@mantine/hooks";
export const trpc = createTRPCReact<AppRouter>();

// The server sends a heartbeat every second - if this long passes without one, the connection is treated as lost even if the socket still looks open
const HEARTBEAT_TIMEOUT_MS = 3500;

const ServerConnectedContext = createContext(false);
/**
 * Whether there is a live connection to the server. While this is false, anything on screen about the outstations may be out of date and cues cannot be sent.
 */
export const useServerConnected = () => useContext(ServerConnectedContext);

const ServerConnectionWatcher = ({ socketOpen, children }: { socketOpen: boolean; children?: ReactNode }) => {
  const lastHeardFromServer = useRef(0);
  const [heartbeatOk, setHeartbeatOk] = useState(false);
  trpc.connectionStatus.webSocketStatus.useSubscription(undefined, {
    onData(data) {
      if (data.status === 200) {
        lastHeardFromServer.current = Date.now();
        setHeartbeatOk(true);
      }
    },
    onError(err) {
      console.error("[Connection status subscription]", err);
    },
  });
  useEffect(() => {
    const interval = setInterval(() => {
      setHeartbeatOk(Date.now() - lastHeardFromServer.current < HEARTBEAT_TIMEOUT_MS);
    }, 500);
    return () => clearInterval(interval);
  }, []);
  return <ServerConnectedContext.Provider value={socketOpen && heartbeatOk}>{children}</ServerConnectedContext.Provider>;
};

export const TRPCProvider = ({ children }: { children?: ReactNode }) => {
  const serverAddress = readLocalStorageValue({ key: "serverAddress", defaultValue: window.location.hostname + ":" + window.location.port });
  const [queryClient] = useState(() => new QueryClient());
  const [socketOpen, setSocketOpen] = useState(false);
  const [wsClient] = useState(() =>
    createWSClient({
      url: `ws://${serverAddress}`,
      onOpen: () => {
        console.log("Socket Connected");
        setSocketOpen(true);
      },
      onClose: () => {
        console.log("Socket Disconnected");
        setSocketOpen(false);
      },
    })
  );
  const [trpcClient] = useState(() =>
    trpc.createClient({
      links: [
        splitLink({
          condition(op) {
            return op.type === "subscription";
          },
          true: wsLink({
            client: wsClient,
          }),
          false: httpBatchLink({
            url: `http://${serverAddress}/api`,
          }),
        }),
      ],
    })
  );

  return (
    <trpc.Provider client={trpcClient} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>
        <ServerConnectionWatcher socketOpen={socketOpen}>{children}</ServerConnectionWatcher>
      </QueryClientProvider>
    </trpc.Provider>
  );
};
