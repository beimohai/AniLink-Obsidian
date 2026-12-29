"""Compare two local engines on the same synthetic library without opening a vault."""
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from statistics import median
import json, subprocess, sys, psutil

def measure(exe, root):
    started = perf_counter()
    proc = subprocess.Popen([str(exe)], cwd=root, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    times = []
    monitor = psutil.Process(proc.pid)
    try:
        for i in range(8):
            before = perf_counter()
            print(json.dumps(dict(id=i,op="scan")), file=proc.stdin, flush=True)
            response = json.loads(proc.stdout.readline())
            assert response["value"]["count"] == 2048, response
            if i:
                times.append((perf_counter()-before)*1000)
            else:
                first = (perf_counter()-started)*1000
        cpu=monitor.cpu_times()
        io=monitor.io_counters()
        rss=monitor.memory_info().rss
    finally:
        proc.stdin.close()
        proc.wait(timeout=10)
    return dict(first_ms=round(first,2), median_ms=round(median(times),2),cpu_ms=round(1000*(cpu.user+cpu.system)),rss_kib=rss//1024,read_bytes=io.read_bytes,write_bytes=io.write_bytes)

with TemporaryDirectory() as temp:
    root=Path(temp)
    for index,exe in enumerate(sys.argv[1:]):
        run=root/str(index)
        for i in range(32):
            folder=run/"media"/str(i)
            folder.mkdir(parents=True)
            for j in range(64):
                (folder/f"{j}.mkv").write_bytes(b"x")
        print(exe,measure(Path(exe).resolve(),run),flush=True)
