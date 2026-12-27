import { useServerConnected } from "../trpc/TRPCProvider";
import { Badge } from "@mantine/core";

export const ConnectionStatus = () => {
  const connected = useServerConnected();
  if (!connected) return (<Badge color="red" fullWidth>Disconnected from Server</Badge>)
  else return (<Badge variant="dot" color="green">Connected to Server</Badge>)
}
