import { useEffect, useState } from "react";
import { ActionIcon, Button, Group, Loader, Table, Text, Title } from "@mantine/core";
import { IconX } from "@tabler/icons-react";
import { notifications } from "@mantine/notifications";
import { trpc } from "../trpc/TRPCProvider";
import { DevicesList } from "../../../server/src/db/controllers/devices";
import { HotkeyAction, HotkeysList, formatKey, keyFor, keyFromEvent } from "./hotkeys";

/**
 * A button showing the key for one button of the Operate page. Click it, then press the key (or key combination) to use.
 */
const KeyCapture = (props: { hotkeys: HotkeysList; action: HotkeyAction; device: number | null; label: string }) => {
  const [capturing, setCapturing] = useState(false);
  const setHotkey = trpc.hotkeys.set.useMutation({
    onError: (error) => {
      notifications.show({ title: "Could not save hotkey", message: error.message, color: "red", autoClose: 5000 });
    },
  });
  const current = keyFor(props.hotkeys, props.action, props.device);
  const { action, device, hotkeys } = props;
  useEffect(() => {
    if (!capturing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.code === "Escape") return setCapturing(false);
      const key = keyFromEvent(event);
      // Just a modifier so far - keep waiting for the rest of the combination
      if (key === null) return;
      const inUse = hotkeys.find((hotkey) => hotkey.key === key && !(hotkey.action === action && hotkey.device === device));
      if (inUse) {
        notifications.show({ title: "Hotkey moved", message: formatKey(key) + " was already in use, and has been moved to this button", autoClose: 4000 });
      }
      setHotkey.mutate({ action, device, key });
      setCapturing(false);
    };
    // Capture phase, so that the key reaches us before anything else on the page reacts to it
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capturing, action, device, hotkeys]);
  return (
    <Group gap={4} wrap="nowrap">
      <Button
        size="xs"
        variant={capturing ? "filled" : current ? "light" : "default"}
        color={capturing ? "orange" : undefined}
        aria-label={props.label}
        onClick={() => setCapturing(!capturing)}
        onBlur={() => setCapturing(false)}
        miw={110}
      >
        {capturing ? "Press a key…" : current ? formatKey(current) : "Set"}
      </Button>
      {current && !capturing ? (
        <ActionIcon size="sm" variant="subtle" color="gray" aria-label={"Remove hotkey for " + props.label} onClick={() => setHotkey.mutate({ action, device, key: null })}>
          <IconX size={14} />
        </ActionIcon>
      ) : null}
    </Group>
  );
};

/**
 * Keyboard shortcuts for the buttons of the Operate page, so that a keyboard or programmable keypad can be laid out to match
 */
export const HotkeySettings = () => {
  const [devices, setDevices] = useState<DevicesList | false>(false);
  const [hotkeys, setHotkeys] = useState<HotkeysList | false>(false);
  trpc.devices.sub.useSubscription(undefined, {
    onData(data) {
      setDevices(data.devices);
    },
  });
  trpc.hotkeys.sub.useSubscription(undefined, {
    onData(data) {
      setHotkeys(data.hotkeys);
    },
  });
  return (
    <>
      <Title order={2} mt="xl">
        Hotkeys
      </Title>
      <Text c="dimmed" mb="md">
        Give the buttons of the Operate page a key each: click a button below, then press the key or key combination (Escape cancels). Hotkeys work while the Operate page is open and is the window being typed into. They are saved on the server, so they apply to every computer used to operate.
      </Text>
      {devices === false || hotkeys === false ? (
        <Loader type="dots" />
      ) : (
        <Table.ScrollContainer minWidth={600}>
          <Table verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Channel</Table.Th>
                <Table.Th>Standby</Table.Th>
                <Table.Th>Preset</Table.Th>
                <Table.Th>Go</Table.Th>
                <Table.Th>Reset</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              <Table.Tr>
                <Table.Td fw={500}>Master</Table.Td>
                <Table.Td>
                  <KeyCapture hotkeys={hotkeys} action="masterStandby" device={null} label="Master Standby" />
                </Table.Td>
                <Table.Td>
                  <Group gap="xs" wrap="nowrap">
                    <KeyCapture hotkeys={hotkeys} action="masterClear" device={null} label="Master Clear" />
                    <Text size="xs" c="dimmed">
                      Clear
                    </Text>
                  </Group>
                </Table.Td>
                <Table.Td>
                  <KeyCapture hotkeys={hotkeys} action="masterGo" device={null} label="Master Go" />
                </Table.Td>
                <Table.Td></Table.Td>
              </Table.Tr>
              {devices
                .filter((device) => device.hidden === false)
                .map((device) => (
                  <Table.Tr key={device.id}>
                    <Table.Td>
                      <Text fw={500}>{device.name}</Text>
                      <Text size="xs" c="dimmed">
                        {device.ip}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <KeyCapture hotkeys={hotkeys} action="standby" device={device.id} label={device.name + " Standby"} />
                    </Table.Td>
                    <Table.Td>
                      <KeyCapture hotkeys={hotkeys} action="preset" device={device.id} label={device.name + " Preset"} />
                    </Table.Td>
                    <Table.Td>
                      <KeyCapture hotkeys={hotkeys} action="go" device={device.id} label={device.name + " Go"} />
                    </Table.Td>
                    <Table.Td>
                      <KeyCapture hotkeys={hotkeys} action="reset" device={device.id} label={device.name + " Reset"} />
                    </Table.Td>
                  </Table.Tr>
                ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </>
  );
};
