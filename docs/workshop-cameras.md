# Private workshop cameras

An administrator can connect a camera to one printer. Add its approved snapshot address to the Hub server configuration. Use a private IPv4 address and an HTTP image endpoint. Hub accepts JPEG, PNG and WebP images up to 1 MB. Hub rejects redirects.

Set `ENMESH_CAMERA_SOURCES` to a JSON array of entries with `orgId`, `printerId` and `url`. For example, `[{"orgId":"WORKSPACE_UUID","printerId":"PRINTER_UUID","url":"http://192.168.1.20/snapshot.jpg"}]`. Replace the IDs and address. Keep credentials out of the address.

The camera starts off. Only owners and admins can view it by default. An owner or admin can share viewing with workspace members. Workspace viewers cannot view it. Recording has a separate switch. Hub takes one still every 30 seconds only while the printer reports an active print. Retention starts at 24 hours and can be set from 1 to 168 hours. The server deletes expired stills. Turning off the camera or recording, or shortening retention, removes affected stills immediately. An owner or admin can delete them at any time.

Each live view and saved image request checks the signed-in user's current workspace membership. Removing access stops future views. The URLs contain no reusable access token. Image checks need a separate choice. The local check compares three saved stills with a current image from the same print. Hub looks back 90 seconds to 30 minutes. The print must advance at least one percentage point or three layers. It can flag a stale feed or a sudden change in the scene. It cannot establish print failure or safety. It cannot control a printer and sends no images to an AI provider. Any future AI check needs separate workspace AI consent.
