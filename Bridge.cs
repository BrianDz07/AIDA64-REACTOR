// REACTOR - local read-only AIDA64 telemetry bridge.
// Builds with the Windows .NET Framework compiler; no external packages.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

internal static class Reactor
{
    private const string MapName = "AIDA64_SensorValues";
    private const int MaxMapping = 262144;
    private static readonly object CacheLock = new object();
    private static readonly Regex Records = new Regex(@"<id>\s*(?<id>[^<]+)\s*</id>\s*<label>(?<label>.*?)</label>\s*<value>\s*(?<value>[^<]*)\s*</value>", RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.Compiled);
    // Restrict outputs to numeric hardware telemetry. In particular, do not expose
    // arbitrary system strings, external IP addresses, serial numbers or usernames.
    private static readonly Regex Allowed = new Regex(@"^(TCPU[A-Z0-9]*|TGPU[0-9]+[A-Z0-9]*|TMOBO|THDD[0-9]+(?:TS[0-9]+)?|TM2[0-9]*|FCPU[0-9]*|FCHA[0-9]*|FSYS|FGPU[0-9]+|F[A-Z]*PUMP[0-9]*|SCPUUTI|SCPUCLK|SMEMUTI|SMEMCLK|SMEMUSED|SMEMTOTAL|SMEMAVAIL|SGPU[0-9]+(?:UTI|CLK|USEDDEMEM|DEMEM|TOTALDEMEM|MEMUTI)|PCPUPKG|PCPU|PGPU[0-9]+|SAIDAFPS|SRTSSFPS)$", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static string cachedJson;
    private static DateTime cachedAt = DateTime.MinValue;
    private static string PublicDir;
    private static IPAddress LanAddress;
    private static IPAddress LanMask;
    private static int ActiveRequests;
    private static int ListenerPort;
    private static readonly List<TcpListener> Listeners = new List<TcpListener>();

    private sealed class Sensor
    {
        public string label { get; set; }
        public double value { get; set; }
    }

    private static Dictionary<string, Sensor> Parse(string raw)
    {
        var sensors = new Dictionary<string, Sensor>(StringComparer.OrdinalIgnoreCase);
        foreach (Match match in Records.Matches(raw ?? ""))
        {
            string id = match.Groups["id"].Value.Trim().ToUpperInvariant();
            if (!Allowed.IsMatch(id)) continue;
            string rawValue = match.Groups["value"].Value.Trim();
            double value;
            if (!double.TryParse(rawValue, NumberStyles.Float, CultureInfo.InvariantCulture, out value) &&
                !double.TryParse(rawValue.Replace(',', '.'), NumberStyles.Float, CultureInfo.InvariantCulture, out value)) continue;
            if (Double.IsNaN(value) || Double.IsInfinity(value)) continue;
            // Values should always be finite and realistic enough for downstream animation.
            if (Math.Abs(value) > 1.0e10) continue;
            string label = id;

            sensors[id] = new Sensor { label = label, value = value };
        }
        return sensors;
    }

    private static string ReadMapping()
    {
        using (var map = MemoryMappedFile.OpenExisting(MapName, MemoryMappedFileRights.Read))
        using (var view = map.CreateViewAccessor(0, 0, MemoryMappedFileAccess.Read))
        {
            int length = (int)Math.Min(view.Capacity, MaxMapping);
            var bytes = new byte[length];
            int n = view.ReadArray(0, bytes, 0, length);
            if (n < 2) return "";
            // AIDA64 normally exports a null-terminated ANSI/UTF-8 byte string.
            // Also cope with UTF-16 builds without chopping at each wide-character zero.
            bool wide = (bytes[0] == 0xff && bytes[1] == 0xfe) || (bytes[0] == (byte)'<' && bytes[1] == 0);
            if (wide)
            {
                int end = n - (n % 2);
                for (int i = 0; i + 1 < n; i += 2) if (bytes[i] == 0 && bytes[i + 1] == 0) { end = i; break; }
                return Encoding.Unicode.GetString(bytes, 0, end);
            }
            int stop = Array.IndexOf(bytes, (byte)0, 0, n);
            if (stop < 0) stop = n;
            try { return new UTF8Encoding(false, true).GetString(bytes, 0, stop); }
            catch (DecoderFallbackException) { return Encoding.Default.GetString(bytes, 0, stop); }
        }
    }

    private static string SnapshotJson()
    {
        lock (CacheLock)
        {
            DateTime now = DateTime.UtcNow;
            if (cachedJson != null && (now - cachedAt).TotalMilliseconds < 750) return cachedJson;
            var sensors = new Dictionary<string, Sensor>(StringComparer.OrdinalIgnoreCase);
            string status = "waiting", detail = "Enable AIDA64 shared memory and select hardware sensors.";
            try
            {
                sensors = Parse(ReadMapping());
                if (sensors.Count > 0) { status = "live"; detail = "AIDA64 shared memory connected"; }
                else detail = "AIDA64 is available, but no supported sensors are selected.";
            }
            catch (UnauthorizedAccessException) { detail = "AIDA64 shared memory access denied. Run the bridge in the signed-in desktop session."; }
            catch (FileNotFoundException) { detail = "Waiting for AIDA64 shared memory."; }
            catch (IOException) { detail = "Waiting for AIDA64 shared memory."; }
            catch (Exception) { detail = "Sensor data temporarily unavailable."; }
            cachedJson = new JavaScriptSerializer().Serialize(new { status = status, detail = detail, timestamp = now.ToString("o"), intervalMs = 1000, sensors = sensors });
            cachedAt = now;
            return cachedJson;
        }
    }

    private static IPAddress LocalMask(IPAddress addr)
    {
        foreach (NetworkInterface nic in NetworkInterface.GetAllNetworkInterfaces())
            foreach (UnicastIPAddressInformation item in nic.GetIPProperties().UnicastAddresses)
                if (item.Address.Equals(addr)) return item.IPv4Mask;
        return null;
    }

    private static bool SameSubnet(IPAddress remote, IPAddress addr, IPAddress mask)
    {
        if (remote == null || addr == null || mask == null) return false;
        if (remote.AddressFamily != AddressFamily.InterNetwork || addr.AddressFamily != AddressFamily.InterNetwork || mask.AddressFamily != AddressFamily.InterNetwork) return false;
        byte[] a = remote.GetAddressBytes(), b = addr.GetAddressBytes(), m = mask.GetAddressBytes();
        for (int i = 0; i < 4; i++) if ((a[i] & m[i]) != (b[i] & m[i])) return false;
        return true;
    }

    private static bool IsLocal(IPAddress addr)
    {
        return IPAddress.IsLoopback(addr) || SameSubnet(addr, LanAddress, LanMask);
    }

    // Permit only numeric addresses of this listener and the local hostname alias.
    // This also rejects arbitrary Host headers used in DNS rebinding attempts.
    private static bool ValidHost(string host)
    {
        if (String.IsNullOrWhiteSpace(host)) return false;
        string h = host.Trim();
        string suffix = ":" + ListenerPort.ToString(CultureInfo.InvariantCulture);
        if (String.Equals(h, "127.0.0.1" + suffix, StringComparison.OrdinalIgnoreCase) ||
            String.Equals(h, "localhost" + suffix, StringComparison.OrdinalIgnoreCase)) return true;
        return LanAddress != null && String.Equals(h, LanAddress + suffix, StringComparison.OrdinalIgnoreCase);
    }
    private static void Respond(NetworkStream stream, int code, string mime, byte[] body, bool head)
    {
        string reason = code == 200 ? "OK" : code == 403 ? "Forbidden" : code == 404 ? "Not Found" : code == 405 ? "Method Not Allowed" : code == 400 ? "Bad Request" : "Service Unavailable";
        string csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
        byte[] headers = Encoding.ASCII.GetBytes("HTTP/1.1 " + code + " " + reason + "\r\nContent-Type: " + mime + "\r\nContent-Length: " + body.Length + "\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: " + csp + "\r\n\r\n");
        stream.Write(headers, 0, headers.Length);
        if (!head) stream.Write(body, 0, body.Length);
    }

    private static byte[] Bytes(string value) { return Encoding.UTF8.GetBytes(value); }

    private static void Handle(object state)
    {
        var client = (TcpClient)state;
        try
        {
            using (client)
            {
                client.ReceiveTimeout = 5000; client.SendTimeout = 5000;
                var remote = ((IPEndPoint)client.Client.RemoteEndPoint).Address;
                using (var stream = client.GetStream())
                {
                    if (!IsLocal(remote)) { Respond(stream, 403, "text/plain; charset=utf-8", Bytes("Local network only"), false); return; }
                    // Bound the request and accept GET/HEAD only. No dynamic file paths.
                    var request = new List<byte>();
                    int ch;
                    bool complete = false;
                    DateTime deadline = DateTime.UtcNow.AddSeconds(5);
                    while (request.Count < 8192 && DateTime.UtcNow < deadline && (ch = stream.ReadByte()) != -1)
                    {
                        request.Add((byte)ch); int count = request.Count;
                        if (count >= 4 && request[count - 4] == 13 && request[count - 3] == 10 && request[count - 2] == 13 && request[count - 1] == 10) { complete = true; break; }
                    }
                    if (!complete) { Respond(stream, 400, "text/plain; charset=utf-8", Bytes("Bad request"), false); return; }
                    string[] lines = Encoding.ASCII.GetString(request.ToArray()).Split(new[] { "\r\n" }, StringSplitOptions.None);
                    string line = lines[0], host = null;
                    int hostCount = 0;
                    for (int i = 1; i < lines.Length; i++)
                    {
                        if (lines[i].StartsWith("Host:", StringComparison.OrdinalIgnoreCase)) { host = lines[i].Substring(5).Trim(); hostCount++; }
                    }
                    if (hostCount != 1 || !ValidHost(host)) { Respond(stream, 403, "text/plain; charset=utf-8", Bytes("Use the local REACTOR address"), false); return; }
                    string[] parts = line.Split(' ');
                    if (parts.Length != 3 || !parts[2].StartsWith("HTTP/1.")) { Respond(stream, 400, "text/plain; charset=utf-8", Bytes("Bad request"), false); return; }
                    bool head = parts[0] == "HEAD";
                    if (parts[0] != "GET" && !head) { Respond(stream, 405, "text/plain; charset=utf-8", Bytes("Read only"), false); return; }
                    string path = parts[1].Split('?')[0];
                    if (path == "/api/telemetry") { Respond(stream, 200, "application/json; charset=utf-8", Bytes(SnapshotJson()), head); return; }
                    if (path == "/api/health") { Respond(stream, 200, "application/json; charset=utf-8", Bytes("{\"status\":\"running\",\"service\":\"AIDA64-REACTOR\"}"), head); return; }
                    string file, mime;
                    switch (path)
                    {
                        case "/": case "/index.html": file = "index.html"; mime = "text/html; charset=utf-8"; break;
                        case "/style.css": file = "style.css"; mime = "text/css; charset=utf-8"; break;
                        case "/app.js": file = "app.js"; mime = "text/javascript; charset=utf-8"; break;
                        default: Respond(stream, 404, "text/plain; charset=utf-8", Bytes("Not found"), head); return;
                    }
                    string full = Path.Combine(PublicDir, file);
                    if (!File.Exists(full)) { Respond(stream, 404, "text/plain; charset=utf-8", Bytes("Dashboard asset missing"), head); return; }
                    Respond(stream, 200, mime, File.ReadAllBytes(full), head);
                }
            }
        }
        catch (IOException) { }
        catch (SocketException) { }
        catch (Exception) { }
        finally { Interlocked.Decrement(ref ActiveRequests); }
    }

    private static void Listen(object state)
    {
        var listener = (TcpListener)state;
        try
        {
            while (true)
            {
                var client = listener.AcceptTcpClient();
                if (Interlocked.Increment(ref ActiveRequests) > 16) { Interlocked.Decrement(ref ActiveRequests); client.Close(); continue; }
                ThreadPool.QueueUserWorkItem(Handle, client);
            }
        }
        catch (SocketException) { }
        catch (ObjectDisposedException) { }
    }

    private static int SelfTest()
    {
        string sample = "<temp><id>TCPU</id><label>CPU &amp; package</label><value>56</value></temp><sys><id>SCPUUTI</id><label>CPU Usage</label><value>34.5</value></sys><fan><id>FCPU</id><label>CPU fan</label><value>1350</value></fan><sys><id>SGPU2UTI</id><label>GPU 2</label><value>85</value></sys><sys><id>SEXTIPADDR</id><label>External IP</label><value>1.2.3.4</value></sys><temp><id>TGPU1</id><label>invalid</label><value>NaN</value></temp>";
        var x = Parse(sample);
        if (x.Count != 4 || x["TCPU"].value != 56 || x["TCPU"].label != "TCPU" || !x.ContainsKey("SGPU2UTI") || x.ContainsKey("SEXTIPADDR")) return 1;
        if (!SameSubnet(IPAddress.Parse("192.168.1.32"), IPAddress.Parse("192.168.1.123"), IPAddress.Parse("255.255.255.0"))) return 2;
        if (SameSubnet(IPAddress.Parse("192.168.2.32"), IPAddress.Parse("192.168.1.123"), IPAddress.Parse("255.255.255.0"))) return 3;
        ListenerPort = 8766; LanAddress = IPAddress.Parse("192.168.1.123");
        if (!ValidHost("127.0.0.1:8766") || !ValidHost("localhost:8766") || !ValidHost("192.168.1.123:8766")) return 4;
        if (ValidHost("example.com:8766") || ValidHost("192.168.1.123:80") || ValidHost("evil.example") || ValidHost(null)) return 5;
        Console.WriteLine("PASS: sensor parser, numeric allow-list, normalized labels, LAN subnet and Host restrictions.");
        return 0;
    }

    public static int Main(string[] args)
    {
        IPAddress bind = IPAddress.Loopback; int port = 8766;
        PublicDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "public");
        for (int i = 0; i < args.Length; i++)
        {
            if (args[i] == "--self-test") return SelfTest();
            if (args[i] == "--inspect") { Console.WriteLine(SnapshotJson()); return 0; }
            if (args[i] == "--bind" && i + 1 < args.Length) { if (!IPAddress.TryParse(args[++i], out bind) || bind.AddressFamily != AddressFamily.InterNetwork || bind.Equals(IPAddress.Any)) { Console.Error.WriteLine("Use a specific local IPv4 address."); return 1; } }
            else if (args[i] == "--port" && i + 1 < args.Length) { if (!Int32.TryParse(args[++i], out port) || port < 1024 || port > 65535) { Console.Error.WriteLine("Port must be 1024-65535."); return 1; } }
            else if (args[i] == "--help") { Console.WriteLine("REACTOR.exe [--bind local IPv4] [--port 8766] [--inspect] [--self-test]"); return 0; }
            else if (args[i] != "--bind" && args[i] != "--port") { Console.Error.WriteLine("Unknown argument: " + args[i]); return 1; }
        }
        if (!File.Exists(Path.Combine(PublicDir, "index.html"))) { Console.Error.WriteLine("public folder not found beside REACTOR.exe"); return 1; }
        if (!IPAddress.IsLoopback(bind))
        {
            LanAddress = bind; LanMask = LocalMask(bind);
            if (LanMask == null) { Console.Error.WriteLine("The configured LAN address isn't assigned to this PC. Update the launch settings."); return 1; }
            byte[] octets = bind.GetAddressBytes();
            if (!(octets[0] == 10 || (octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31) || (octets[0] == 192 && octets[1] == 168))) { Console.Error.WriteLine("Only private LAN IPv4 addresses are accepted."); return 1; }
        }
        try
        {
            ListenerPort = port;
            var local = new TcpListener(IPAddress.Loopback, port); local.ExclusiveAddressUse = true; local.Start(); Listeners.Add(local);
            if (!IPAddress.IsLoopback(bind)) { var lan = new TcpListener(bind, port); lan.ExclusiveAddressUse = true; lan.Start(); Listeners.Add(lan); }
            foreach (var listener in Listeners) { var thread = new Thread(Listen) { IsBackground = true }; thread.Start(listener); }
#if !BACKGROUND
            Console.Title = "REACTOR";
#endif
            Console.WriteLine("REACTOR | local telemetry server");
            Console.WriteLine("PC:    http://127.0.0.1:" + port);
            if (!IPAddress.IsLoopback(bind)) Console.WriteLine("Phone: http://" + bind + ":" + port);
            Console.WriteLine("Demo:  http://127.0.0.1:" + port + "/?demo=1");
            Console.WriteLine("Read-only. Local subnet only. Stop with Ctrl+C.");
            var quit = new ManualResetEvent(false);
#if !BACKGROUND
            Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e) { e.Cancel = true; quit.Set(); };
#endif
            quit.WaitOne();
            return 0;
        }
        catch (SocketException ex) { Console.Error.WriteLine("Unable to bind the telemetry server: " + ex.Message); return 2; }
        finally { foreach (var listener in Listeners) listener.Stop(); }
    }
}
