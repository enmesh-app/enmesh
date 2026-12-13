"""Pair a mounted folder with a NAS-only key for this desktop session."""

import re
import subprocess
import sys
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

WORKER = Path(__file__).resolve().with_name("enmesh-geometry-worker")
INTERVALS = {"Manual": 0, "Hourly": 60, "Daily": 1440}


@dataclass(frozen=True)
class Pair:
    origin: str
    key: str = field(repr=False)
    folder: Path

    def start(self, worker: Path = WORKER) -> subprocess.Popen:
        # The scanner validates HTTPS, rejects redirects and opens the root without following links.
        if not self.folder.is_absolute() or not re.fullmatch(r"enm_[a-zA-Z0-9_-]+", self.key):
            raise ValueError("Choose a mounted folder and a NAS sync key.")
        if not self.folder.is_dir() or self.folder.is_symlink():
            raise OSError("The folder is unavailable.")
        return subprocess.Popen([str(worker), "sync-nas", "--hub", self.origin, str(self.folder)],
                                env={"ENMESH_NAS_KEY": self.key}, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, errors="replace")


def result(process: subprocess.Popen) -> tuple[str, bool]:
    output, error = process.communicate()
    if process.returncode == 0:
        return output.strip(), False
    if re.search(r"Hub rejected the .* request \((401|403)\b", error):
        return "Hub refused the key. Disconnect and pair with a new NAS sync key.", True
    if "Invalid" in error or "Use an HTTPS" in error:
        return "Review the Hub address and key. Use HTTPS or local loopback.", True
    return "Scan incomplete. Reconnect the share and Hub, then refresh.", False


def main() -> None:
    import tkinter as tk
    from tkinter import filedialog, ttk
    from concurrent.futures import ThreadPoolExecutor

    root = tk.Tk()
    root.title("Enmesh · NAS catalog")
    window = ttk.Frame(root, padding=22)
    window.grid(sticky="nsew")
    root.columnconfigure(0, weight=1)
    window.columnconfigure(0, weight=1)
    ttk.Label(window, text="Pair a read-only folder", font=("Helvetica", 17, "bold")).grid(sticky="w")
    ttk.Label(window, wraplength=470, text="In Hub, open Settings → API Keys and choose NAS sync only. "
              "Use one key per folder. Hub receives names, sizes, dates, hashes and available previews. "
              "Original files stay on the share.").grid(sticky="w", pady=8)
    ttk.Label(window, text="Hub address (https://…)").grid(sticky="w")
    origin = ttk.Entry(window, width=52)
    origin.grid(sticky="ew")
    ttk.Label(window, text="NAS sync key").grid(sticky="w", pady=(8, 0))
    key = ttk.Entry(window, show="•")
    key.grid(sticky="ew")
    folder = tk.StringVar()
    def choose():
        path = filedialog.askdirectory(mustexist=True, parent=root)
        if path:
            folder.set(path)
    picker = ttk.Button(window, text="Choose mounted folder…", command=choose)
    picker.grid(sticky="w", pady=(10, 0))
    ttk.Label(window, textvariable=folder, wraplength=470).grid(sticky="w")
    ttk.Label(window, text="Refresh while this window stays open").grid(sticky="w", pady=(10, 0))
    interval = ttk.Combobox(window, values=list(INTERVALS), state="readonly")
    interval.current(0)
    interval.grid(sticky="w")
    actions = ttk.Frame(window)
    actions.grid(sticky="w", pady=12)
    status = tk.StringVar(value="The key stays in memory until you disconnect or quit.")
    last = tk.StringVar(value="No completed scan in this session.")
    for text in (status, last):
        ttk.Label(window, textvariable=text, wraplength=470).grid(sticky="w", pady=3)
    pool = ThreadPoolExecutor(max_workers=1)
    timer = process = pair = None

    def cancel_timer():
        nonlocal timer
        if timer is not None:
            root.after_cancel(timer)
            timer = None
        next_run.set("")

    def disconnect():
        nonlocal pair
        cancel_timer()
        pair = None
        for widget in (origin, key, picker):
            widget.configure(state="normal")
        key.delete(0, "end")
        refresh.configure(text="Pair and scan")
        unpair.configure(state="disabled")
        status.set("Disconnected. The schedule stopped.")
        last.set("No completed scan in this session.")

    def complete(message, stop=False):
        nonlocal process
        process = None
        interval.configure(state="readonly")
        refresh.configure(state="normal")
        unpair.configure(state="normal" if pair else "disabled")
        if stop:
            disconnect()
        now = datetime.now()
        if message.startswith("Indexed "):
            last.set(now.strftime("Last success %Y-%m-%d %H:%M · ") + message)
            message = "Catalog up to date."
        status.set(message)
        schedule()

    def schedule(event=None):
        nonlocal timer
        cancel_timer()
        minutes = INTERVALS[interval.get()]
        if pair and minutes and not process:
            timer = root.after(minutes * 60000, scan)
            next_run.set((datetime.now()+timedelta(minutes=minutes)).strftime("Next scan %Y-%m-%d %H:%M"))
        else:
            next_run.set("")

    def scan():
        nonlocal process, pair
        if process:
            return
        cancel_timer()
        next_run.set("")
        if pair is None:
            pair = Pair(origin.get().strip(), key.get().strip(), Path(folder.get()))
            if not pair.origin or not folder.get():
                pair = None
                status.set("Enter the Hub address and choose a folder.")
                return
            for widget in (origin, key, picker):
                widget.configure(state="disabled")
            refresh.configure(text="Refresh now")
        try:
            process = pair.start()
        except ValueError as error:
            complete(str(error), True)
            return
        except OSError:
            complete("Cannot start the scanner. Reconnect the share or reinstall the package.")
            return
        status.set("Reading the folder and sending catalog details…")
        for widget in (refresh, unpair, interval):
            widget.configure(state="disabled")
        task = pool.submit(result, process)
        def poll():
            if task.done():
                try:
                    complete(*task.result())
                except OSError:
                    complete("The scanner stopped. Refresh to try again.")
            else:
                root.after(250, poll)
        poll()

    def close():
        cancel_timer()
        if process is not None:
            process.terminate()
        pool.shutdown(wait=False)
        root.destroy()

    refresh = ttk.Button(actions, text="Pair and scan", command=scan)
    refresh.pack(side="left")
    unpair = ttk.Button(actions, text="Disconnect", command=disconnect, state="disabled")
    unpair.pack(side="left", padx=8)
    interval.bind("<<ComboboxSelected>>", schedule)
    next_run = tk.StringVar()
    ttk.Label(window, textvariable=next_run).grid(sticky="w")
    root.protocol("WM_DELETE_WINDOW", close)
    root.mainloop()


if __name__ == "__main__":
    if "--smoke-test" in sys.argv:
        import tkinter
        subprocess.run([str(WORKER), "sync-nas", "--help"], check=True)
    else:
        main()
