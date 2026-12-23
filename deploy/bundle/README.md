# Run Enmesh on a Linux server

This bundle uses Hub and its worker at @HUB@ and Studio at @STUDIO@.
Install Docker with Compose v2, OpenSSL and unzip.
Download the ZIP and checksum from the same release.
Use a separate folder for each installation. Keep its name across upgrades.
Run these commands from that folder.

```sh
sha256sum -c Enmesh-Compose.sha256
unzip Enmesh-Compose.zip
sh setup.sh
docker compose up -d --wait
```

Open http://localhost:3000 to create the first admin account.
For a remote host, use an SSH tunnel or an authenticated HTTPS proxy.
For a proxy, set APP_ORIGIN in .env to the public URL of Hub.
PostgreSQL has no host port. Keep .env private. Setup preserves existing secrets.
For a model folder, set ENMESH_HOST_LIBRARY_DIR to its absolute path in .env.
Run Compose again and attach /library in Hub. Both services mount it for reading only.

## File access

Hub and its worker run as user and group 65532. Give this user permission to read your library
and enter its folders. Keep the library mount read-only. Do not change library ownership.
If your host maps container user IDs, use the mapped ID for file access.

At startup, Compose runs `prepare-data` once as root without network access.
It checks the managed Inbox and preview folders. On an upgrade from root, it changes
their owner to 65532 before Hub starts. It cannot access your library or database.
A large Inbox can take time. To check progress, run `docker compose logs prepare-data`.

## Add Studio

Run `docker compose --profile studio up -d --wait` to start both tools.
Run `docker compose up -d --wait studio` for Studio alone.
Put an executable Linux solidcraft-cli in tools/ for builds and exports.
Run `docker compose exec studio /opt/bin/solidcraft-cli --version` to check it.
Open http://127.0.0.1:8765 on the server. Studio uses the Linux host network.
For remote access, follow the [Studio proxy and tool instructions](https://enmesh.app/docs/studio/).
Use a separate HTTPS origin for each tool.
To scan files on another host, use the [remote NAS guide](https://enmesh.app/docs/storage-and-archives/#sync-a-remote-nas-catalog).
The optional scanner runs separately from this stack.

## Back up and upgrade

Save .env and the old release files in a private backup folder.
Stop writes before you copy data. Back up your source library separately.
For Hub alone, skip the Studio archive.

```sh
umask 077
mkdir backup
docker compose --profile studio stop studio geometry-worker app
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > backup/hub.dump
docker compose run --rm -T --no-deps app tar -C /data -cf - . > backup/hub.tar
docker compose run --rm -T --no-deps --user root studio tar -C /data -cf - . > backup/studio.tar
```

Check the new ZIP against its checksum. Extract it with `unzip -o Enmesh-Compose.zip` in the same folder.
Run `sh setup.sh` again. Keep the same Compose project name and database credentials.
Run `docker compose pull` and `docker compose up -d --wait`.
For Studio, add `--profile studio` after `compose` in both commands.
Check your workspace, a preview and a saved design before you resume work.
Never use `down -v` on your installation.

## Restore or roll back

Stop the failed stack. Keep its volumes for diagnosis.
Use a new folder and a new Compose project name with fresh volumes.
Copy the previous release files, .env and backup folder there. Run `sh setup.sh`.
Check any absolute paths in .env. Restore into an empty database before you start Hub.

```sh
docker compose up -d --wait postgres
docker compose exec -T postgres sh -c 'pg_restore --exit-on-error -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < backup/hub.dump
docker compose run --rm -T --no-deps app tar -C /data -xf - < backup/hub.tar
docker compose run --rm -T --no-deps --user root studio tar -C /data -xf - < backup/studio.tar
docker compose --profile studio up -d --wait
```

For Hub alone, skip both Studio steps and run `docker compose up -d --wait`.
Restore the database and files from the same backup. Do not run older code on a newer database.


## Image licenses and source

Each Wolfi package keeps its own license.
See `/var/lib/db/sbom` for the package records and `/usr/share/doc` for notices.
The [release](https://github.com/enmesh-app/enmesh/releases/tag/v@HUB@) includes Wolfi source archives and checksums.
Choose the image and CPU type that match your server.
Each archive lists the installed packages in `packages.txt` and includes source for the copyleft packages.
You can install Enmesh without these archives.
