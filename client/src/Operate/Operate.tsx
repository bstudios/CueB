import { useState } from "react";
import { Button, Grid, Stack, Avatar, Card, Text, Alert, Loader } from "@mantine/core";
import { IconAlertTriangle, IconCheck, IconDownload, IconPlugConnectedX, IconSendOff } from "@tabler/icons-react";
import { notifications } from "@mantine/notifications";
import { trpc, useServerConnected } from "../trpc/TRPCProvider";
import { Device, DevicesList } from "../../../server/src/db/controllers/devices";
import type { DeviceStatus, DeviceStatuses } from "../../../server/src/osc";
import classes from "./Operate.module.css";
import { Link } from "react-router-dom";
import { firmwareUpdateAvailable } from "../Devices/Components/DeviceCard";

const STATE_NAMES: { [state: number]: string } = {
  1: "Reset",
  2: "Standby",
  5: "Go",
  7: "Identify",
};

/**
 * Sends a cue to the server. If the server cannot be reached the operator is told straight away, rather than the press silently doing nothing.
 */
const useSetState = () =>
  trpc.devices.setState.useMutation({
    onError: (error) => {
      notifications.show({
        title: "Cue not sent",
        message: "The server could not be reached: " + error.message,
        color: "red",
        autoClose: 5000,
      });
    },
  });

/**
 * The buttons never toggle: Standby always means standby, Go always means go and Reset always clears. A double press, or a press that lands just as the state changes, can therefore never cancel a cue.
 */
const DeviceChannelDisplay = (props: { device: Device, status: DeviceStatus | undefined, locked: boolean, devicesInMasterChannel: number[], setDevicesInMasterChannel: React.Dispatch<React.SetStateAction<number[]>> }) => {
  const setState = useSetState();
  if (!props.device || props.device === undefined || props.device.id === undefined) return null;
  const deviceId = props.device.id;
  const state = props.status ? props.status.state : false;
  const pending = props.status ? props.status.pending : null;
  const failed = props.status ? props.status.failed : null;
  const send = (newState: number) => setState.mutate({ id: deviceId, newState });
  return (
    <Card>
      <Text fw={500} ta="center" mb="md">
        {props.device.name}
      </Text>
      {failed !== null ? (
        <Alert color="red" variant="filled" title={(STATE_NAMES[failed] ?? "Cue") + " not delivered"} icon={<IconSendOff />} mb="md">
          The outstation did not confirm the cue, so it was abandoned. It will not be sent again unless you press the button again.
        </Alert>
      ) : null}
      {state === false ? (
        <Alert variant="transparent" title="Device Disconnected" icon={<IconPlugConnectedX />} mb="md">
          Outstation is not responding - check the network connection of this device, or change the IP address in <Link to={"/devices/" + props.device.id}>device settings</Link>.
        </Alert>
      ) : null}
      {state === 6 ? (
        <Alert color="red" title="Panic Mode" icon={<IconAlertTriangle />} mb="md">
          Outstation has been placed in panic mode by operator
          <Button mt={10} size="lg" color="yellow" fullWidth={true} disabled={props.locked} loading={pending === 1} onClick={() => send(1)}>
            Reset
          </Button>
        </Alert>
      ) : null
      }
      {state === 7 ? (
        <Alert color="yellow" title="Identify Mode" icon={<IconAlertTriangle />} mb="md">
          Outstation lights are blinking
          <Button mt={10} size="lg" color="yellow" fullWidth={true} disabled={props.locked} loading={pending === 1} onClick={() => send(1)}>
            Reset
          </Button>
        </Alert>
      ) : null
      }
      {
        state !== false && state !== 6 && state !== 7 ? (
          <Stack justify="flex-start" gap="lg">
            <Button
              size="xl"
              tt="uppercase"
              radius={0}
              fullWidth
              type="button"
              color="red"
              loaderProps={{ type: "dots" }}
              loading={pending === 2}
              disabled={props.locked}
              className={classes.flashButton}
              data-flash={state === 2 ? "true" : "false"}
              data-opacity={state !== 3 ? "true" : "false"}
              rightSection={
                state === 3 ? (
                  <Avatar variant="outline" radius="xl" color="white">
                    <IconCheck />
                  </Avatar>
                ) : null
              }
              onClick={() => send(2)}
            >
              Standby
            </Button>
            <Button
              rightSection={
                props.devicesInMasterChannel.includes(deviceId) ? (
                  <Avatar variant="filled" radius="xl" color="dark">
                    <IconCheck />
                  </Avatar>
                ) : null
              }
              size="xl"
              tt="uppercase"
              radius={0}
              fullWidth
              type="button"
              color="orange"
              className={classes.flashButton}
              data-flash={"false"}
              data-opacity={props.devicesInMasterChannel.includes(deviceId) ? "false" : "true"}
              onClick={() => {
                props.setDevicesInMasterChannel((prevState) => {
                  if (prevState.includes(deviceId)) {
                    return prevState.filter((id) => id !== deviceId);
                  }
                  return [...prevState, deviceId];
                });
              }}
            >
              Preset
            </Button>
            <Button
              size="xl"
              tt="uppercase"
              radius={0}
              fullWidth
              type="button"
              color="green"
              loaderProps={{ type: "dots" }}
              loading={pending === 5}
              disabled={props.locked}
              className={classes.flashButton}
              data-flash={"false"}
              data-opacity={state !== 5 ? "true" : "false"}
              onClick={() => send(5)}
            >
              Go
            </Button>
            <Button
              size="md"
              tt="uppercase"
              radius={0}
              fullWidth
              type="button"
              variant="default"
              loaderProps={{ type: "dots" }}
              loading={pending === 1}
              disabled={props.locked || (state === 1 && pending === null)}
              onClick={() => send(1)}
            >
              Reset
            </Button>
          </Stack>
        ) : null
      }
    </Card>
  );
};

const MasterChannel = (props: { locked: boolean, devicesInMasterChannel: number[], setDevicesInMasterChannel: React.Dispatch<React.SetStateAction<number[]>> }) => {
  const setState = useSetState();
  return (
    <Card>
      <Text fw={500} ta="center" mb="md">
        Master
      </Text>
      <Stack justify="flex-start" gap="lg">
        <Button
          size="xl"
          tt="uppercase"
          radius={0}
          fullWidth
          type="button"
          color="red"
          rightSection={
            props.devicesInMasterChannel.length > 0 ? (
              <Avatar variant="white" radius="xl" color="dark">
                {props.devicesInMasterChannel.length}
              </Avatar>
            ) : null
          }
          disabled={props.locked || props.devicesInMasterChannel.length < 1}
          onClick={() => {
            props.devicesInMasterChannel.forEach((deviceId) => {
              setState.mutate({ id: deviceId, newState: 2 });
            });
          }}
        >
          Standby
        </Button>
        <Button
          size="xl"
          tt="uppercase"
          radius={0}
          fullWidth
          type="button"
          color="orange"
          disabled={props.devicesInMasterChannel.length < 1}
          onClick={() => {
            props.setDevicesInMasterChannel([]);
          }}
        >
          Clear
        </Button>
        <Button
          size="xl"
          tt="uppercase"
          radius={0}
          fullWidth
          type="button"
          color="green"
          rightSection={
            props.devicesInMasterChannel.length > 0 ? (
              <Avatar variant="white" radius="xl" color="dark">
                {props.devicesInMasterChannel.length}
              </Avatar>
            ) : null
          }
          disabled={props.locked || props.devicesInMasterChannel.length < 1}
          onClick={() => {
            props.devicesInMasterChannel.forEach((deviceId) => {
              setState.mutate({ id: deviceId, newState: 5 });
            });
          }}
        >
          Go
        </Button>
      </Stack>
    </Card>
  );
};

export const Operate = () => {
  const connected = useServerConnected();
  const [devices, setDevices] = useState<DevicesList | false>(false);
  const [deviceStatus, setDeviceStatus] = useState<DeviceStatuses>({});
  const [devicesInMasterChannel, setDevicesInMasterChannel] = useState<Array<number>>([]);
  trpc.devices.sub.useSubscription(undefined, {
    onStarted() {
      console.log("[Devices subscription] Connected");
    },
    onData(data) {
      setDevices(data.devices);
    },
    onError(err) {
      console.error('[Devices Subscription]', err);
    }
  });
  trpc.devices.subStatus.useSubscription(undefined, {
    onStarted() {
      console.log("[Devices status subscription] Connected");
    },
    onData(data) {
      setDeviceStatus(data);
    },
    onError(err) {
      console.error('[Devices status Subscription]', err);
    }
  });
  const serverFirmware = trpc.devices.firmware.useQuery().data?.version ?? null;
  const [updatePromptDismissed, setUpdatePromptDismissed] = useState(false);
  if (devices === false) return <Loader size="xl" type="dots" />;
  const devicesToUpdate = devices.filter((device) => firmwareUpdateAvailable(deviceStatus[device.id], serverFirmware)).length;
  if (devices.length === 0)
    return <div>Setup your devices in the Devices tab</div>;
  return (
    <>
      {!connected ? (
        <Alert color="red" variant="filled" title="Disconnected from server" icon={<IconPlugConnectedX />} mb="md">
          Cues cannot be sent, and what is shown below may be out of date. Trying to reconnect...
        </Alert>
      ) : null}
      {devicesToUpdate > 0 && !updatePromptDismissed ? (
        <Alert color="yellow" title="Firmware update available" icon={<IconDownload />} mb="md" withCloseButton onClose={() => setUpdatePromptDismissed(true)}>
          {devicesToUpdate === 1 ? "1 outstation has" : devicesToUpdate + " outstations have"} older firmware than this version of CueB ({serverFirmware}). Update from the <Link to="/devices">Devices</Link> page when you are not running a show.
        </Alert>
      ) : null}
      <Grid justify="center" columns={12} gutter="sm">
        <Grid.Col span={{ base: 12, sm: 6, md: 4, lg: 3, xl: 2 }}>
          <MasterChannel locked={!connected} devicesInMasterChannel={devicesInMasterChannel} setDevicesInMasterChannel={setDevicesInMasterChannel} />
        </Grid.Col>
        {devices
          .filter((device) => device.hidden === false)
          //.sort((a, b) => a.channel - b.channel)
          .map((device) => (
            <Grid.Col span={{ base: 12, sm: 6, md: 4, lg: 3, xl: 2 }} key={device.id}>
              <DeviceChannelDisplay device={device} status={deviceStatus[device.id]} locked={!connected} devicesInMasterChannel={devicesInMasterChannel} setDevicesInMasterChannel={setDevicesInMasterChannel} />
            </Grid.Col>
          ))}
      </Grid>
    </>
  );
};
