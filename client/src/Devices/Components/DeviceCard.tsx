import { Text, Card, Button, Badge, Menu, Loader, Modal, Table, Code, Alert } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import {
  IconTrash,
  IconBulb,
  IconPencil,
  IconRefresh,
  IconDownload,
  IconPower,
  IconStethoscope,
} from "@tabler/icons-react";

import { useNavigate } from "react-router-dom";
import { Device } from "../../../../server/src/db/controllers/devices";
import type { DeviceStatus } from "../../../../server/src/osc";
import type { DeviceDiagnostics } from "../../../../server/src/db/controllers/devices";
import { trpc } from "../../trpc/TRPCProvider";
import { notifications } from "@mantine/notifications";

const DeviceBlinkButton = (props: { device: Device }) => {
  const setState = trpc.devices.setState.useMutation();
  return (
    <Menu.Item
      leftSection={<IconBulb />}
      onClick={() => {
        notifications.show({
          title: "Identify",
          message: "Blinking lights on " + props.device?.name,
          autoClose: 5000,
          withCloseButton: false,
          loading: true,
        });
        if (props.device)
          setState.mutate({
            id: props.device.id,
            newState: 7,
          });
      }}
    >
      Identify
    </Menu.Item>
  );
};

const SyncDeviceButton = (props: { device: Device }) => {
  const syncMutation = trpc.devices.requestSync.useMutation({
    onError: (error) => {
      notifications.show({
        title: "Error",
        message: error.message,
        color: "red",
        autoClose: 5000,
      });
    },
  });
  return (
    <Menu.Item
      leftSection={<IconRefresh />}
      onClick={() => {
        notifications.show({
          title: "Fetching configuration",
          message: "Syncing " + props.device?.name,
          autoClose: 5000,
          withCloseButton: false,
          loading: true,
        });
        if (props.device)
          syncMutation.mutate({
            id: props.device.id,
          });
      }}
    >
      Sync Device
    </Menu.Item>
  );
};

/**
 * Whether the server has firmware for this outstation that it is not already running
 */
export const firmwareUpdateAvailable = (status: DeviceStatus | undefined, serverFirmware: string | null | undefined) =>
  !!serverFirmware && !!status && status.state !== false && !!status.firmware && status.firmware !== "simulator" && status.firmware !== serverFirmware;

export const useUpdateFirmware = () =>
  trpc.devices.updateFirmware.useMutation({
    onError: (error) => {
      notifications.show({
        title: "Could not update",
        message: error.message,
        color: "red",
        autoClose: 5000,
      });
    },
  });

const UpdateFirmwareButton = (props: { device: Device; serverFirmware: string }) => {
  const updateFirmware = useUpdateFirmware();
  return (
    <Menu.Item
      leftSection={<IconDownload />}
      onClick={() => {
        if (props.device) updateFirmware.mutate({ id: props.device.id });
      }}
    >
      Update firmware to {props.serverFirmware}
    </Menu.Item>
  );
};

const RestartDeviceButton = (props: { device: Device }) => {
  const reboot = trpc.devices.reboot.useMutation({
    onSuccess: () => {
      notifications.show({
        title: "Restarting",
        message: (props.device?.name ?? "Outstation") + " has been asked to restart. It will be offline for a few seconds.",
        autoClose: 5000,
      });
    },
    onError: (error) => {
      notifications.show({ title: "Error", message: error.message, color: "red", autoClose: 5000 });
    },
  });
  return (
    <Menu.Item
      leftSection={<IconPower />}
      onClick={() => {
        if (props.device) reboot.mutate({ id: props.device.id });
      }}
    >
      Restart
    </Menu.Item>
  );
};

const formatDuration = (seconds: number) => {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
};

const STAT_NAMES: { [key: string]: string } = {
  cuesApplied: "Cues applied",
  cuesRepeated: "Repeated cues ignored",
  localChanges: "Changes made on the outstation",
  retransmits: "Changes sent again (not acknowledged first time)",
  pings: "Pings from server",
  ignoredMessages: "Messages not understood",
  sendFailures: "Failed sends",
  secondsSinceServerHeard: "Seconds since server last heard",
};

/**
 * What the outstation reports about itself, for working out what is wrong with one that is misbehaving
 */
const DiagnosticsView = (props: { data: DeviceDiagnostics }) => {
  const data = props.data;
  const rows: [string, string][] = [
    ["Firmware", data.version ?? "?"],
    ["Serial", data.serial ?? "?"],
    ["Unique ID", data.uid ?? "?"],
    ["State", data.stateString ?? "?"],
    ["Running for", data.uptimeSeconds !== undefined ? formatDuration(data.uptimeSeconds) : "?"],
    ["Last restart caused by", data.resetCause ?? "?"],
    ["Processor temperature", data.cpuTempDegrees !== undefined ? data.cpuTempDegrees.toFixed(1) + "°C" : "?"],
    ["Last firmware update", data.lastUpdate ? `${data.lastUpdate.ok ? "Installed" : "Failed"}${data.lastUpdate.version ? " (" + data.lastUpdate.version + ")" : ""}${data.lastUpdate.ok ? "" : ": " + (data.lastUpdate.message ?? "")}` : "None"],
  ];
  for (const [key, value] of Object.entries(data.stats ?? {})) {
    rows.push([STAT_NAMES[key] ?? key, value === null ? "Never" : String(value)]);
  }
  return (
    <>
      {data.resetCause === "watchdog" ? (
        <Alert color="yellow" mb="md" title="Restarted by its watchdog">
          This outstation last restarted because it froze. If this keeps happening, check the crash log below and the network connection.
        </Alert>
      ) : null}
      <Table>
        <Table.Tbody>
          {rows.map(([name, value]) => (
            <Table.Tr key={name}>
              <Table.Td>{name}</Table.Td>
              <Table.Td>{value}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <Text fw={500} mt="md">Last crash</Text>
      {data.lastCrash ? <Code block>{data.lastCrash}</Code> : <Text c="dimmed">No crash recorded</Text>}
    </>
  );
};

export const DeviceCard = (props: { device: Device; status?: DeviceStatus; serverFirmware?: string | null }) => {
  const navigate = useNavigate();
  const deleteDevice = trpc.devices.delete.useMutation();
  // The diagnostics window lives here rather than in the menu, as the menu's contents disappear when it closes
  const [diagnosticsOpened, { open: openDiagnostics, close: closeDiagnostics }] = useDisclosure(false);
  const diagnostics = trpc.devices.diagnostics.useMutation();
  if (!props.device) return <Text>Loading</Text>;
  const updateAvailable = firmwareUpdateAvailable(props.status, props.serverFirmware);
  return (
    <Card shadow="sm" p="lg" radius="md" withBorder>
      <Modal opened={diagnosticsOpened} onClose={closeDiagnostics} title={"Diagnostics: " + (props.device.name ?? "")} size="lg" centered>
        {diagnostics.isPending ? <Loader type="dots" /> : null}
        {diagnostics.error && !diagnostics.isPending ? <Alert color="red" title="Could not read diagnostics">{diagnostics.error.message}</Alert> : null}
        {diagnostics.data && !diagnostics.isPending ? <DiagnosticsView data={diagnostics.data} /> : null}
      </Modal>
      <Text>{props.device.name ?? ""}</Text>
      <Text>{props.device.location}</Text>
      <Badge variant="outline">IP: {props.device?.ip}</Badge>
      <Badge variant="light">
        {props.status?.firmware ? "Version " + props.status.firmware : "Version ??"}
      </Badge>
      <Badge variant="dot" color={props.status && props.status.state !== false ? "green" : "red"}>
        {props.status && props.status.state !== false ? "Online" : "Offline"}
      </Badge>
      {props.status?.update === "updating" ? (
        <Badge color="blue" leftSection={<Loader size={10} color="white" />}>Updating firmware</Badge>
      ) : props.status?.update === "failed" ? (
        <Badge color="red">Update failed</Badge>
      ) : updateAvailable ? (
        <Badge color="yellow">Update available: {props.serverFirmware}</Badge>
      ) : null}
      <Menu withinPortal>
        <Menu.Target>
          <Button variant="light" fullWidth mt="md" radius="md">
            Menu
          </Button>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Label>Device</Menu.Label>
          <Menu.Item
            disabled={true}
            leftSection={<IconPencil />}
            onClick={() => navigate("/devices/" + props.device?.id)}
          >
            Settings
          </Menu.Item>
          <DeviceBlinkButton device={props.device} />
          <SyncDeviceButton device={props.device} />
          <Menu.Item
            leftSection={<IconStethoscope />}
            onClick={() => {
              if (props.device) diagnostics.mutate({ id: props.device.id });
              openDiagnostics();
            }}
          >
            Diagnostics
          </Menu.Item>
          <RestartDeviceButton device={props.device} />
          {updateAvailable && props.serverFirmware && props.status?.update !== "updating" ? (
            <UpdateFirmwareButton device={props.device} serverFirmware={props.serverFirmware} />
          ) : null}
          <Menu.Item
            color={"red"}
            leftSection={<IconTrash />}
            onClick={() => {
              if (props.device) deleteDevice.mutate({ id: props.device.id });
            }}
          >
            Remove from Project
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </Card>
  );
};
