# Set up Workshop alerts

Hub keeps a timeline for each connected printer. The server records events while the browser is closed.
The [Workshop guide](https://enmesh.app/docs/print-queue/#check-an-alert) shows how to open a print and review the result.
You do not need a camera, AI, or permission to start prints.

## Choose the events

In **Workshop**, open **Alert rules** as an owner or admin.
Choose pauses, runout, errors, lost contact or completion. Normal print progress stays quiet.
A printer rule replaces its group rule. The group rule replaces the defaults.
Hub skips new alerts for printers marked off, under repair or in storage.
The timeline still shows their events.

Hub groups contact losses in the same workspace for one minute.
A shared alert lists each affected printer and links to each known print.
A restored connection appears in the timeline.
Hub does not treat lost contact or an idle printer as a finished job.
History from before the first live reading does not trigger completion alerts.

## Connect a filament sensor

Set `ENMESH_FILAMENT_SENSORS` on the Hub server.
Copy the workspace ID from **Connect printer**. Get each printer ID from `GET /api/v1/workshop`.
Use the exact name from your Klipper settings.

```dotenv
ENMESH_FILAMENT_SENSORS='[{"orgId":"WORKSPACE_UUID","printerId":"PRINTER_UUID","sensor":"filament_switch_sensor tool0"}]'
```

Restart Hub after changing the server environment.
Hub reads the sensor through Moonraker.
Runout requires an enabled sensor that reports no filament during a print or pause.
Without this signal, Hub can still report a pause.

See the [Klipper sensor reference](https://www.klipper3d.org/Status_Reference.html#filament_switch_sensor)
and the [Moonraker query guide](https://moonraker.readthedocs.io/en/latest/external_api/printer/) for details.

## Choose where to receive alerts

By default, alerts stay in Workshop. To receive notices outside Hub, follow the [delivery guide](alert-delivery.md).
Allow the channel under **Alert rules**. Each person must also opt in under **My delivery**.
Quiet hours use the time zone in the workspace rule. Hub skips external notices during those hours.
It does not send a backlog afterward.
To silence repeats for one job, select **Mute 1h**. To clear a shared alert, select **Acknowledge**.

For images, follow the [private camera guide](workshop-cameras.md).
Only give users access to Hub. Keep camera and printer addresses on the private network.
