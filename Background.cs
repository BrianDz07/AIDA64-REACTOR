using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Threading;

internal static class ReactorBackground
{
    private static bool PrivateAddress(IPAddress address)
    {
        if (address == null || address.AddressFamily != AddressFamily.InterNetwork) return false;
        byte[] b = address.GetAddressBytes();
        return b[0] == 10 || b[0] == 192 && b[1] == 168 || b[0] == 172 && b[1] >= 16 && b[1] <= 31;
    }

    // Auto is explicitly opt-in, and refuses to guess when more than one
    // active gateway-backed private IPv4 is available.
    private static IPAddress SelectAddress()
    {
        var choices = new List<IPAddress>();
        foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (nic.OperationalStatus != OperationalStatus.Up || nic.NetworkInterfaceType == NetworkInterfaceType.Loopback || nic.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;
            var props = nic.GetIPProperties();
            bool gateway = false;
            foreach (var g in props.GatewayAddresses)
                if (g.Address.AddressFamily == AddressFamily.InterNetwork && !g.Address.Equals(IPAddress.Any)) gateway = true;
            if (!gateway) continue;
            foreach (var ip in props.UnicastAddresses)
                if (PrivateAddress(ip.Address) && !choices.Contains(ip.Address)) choices.Add(ip.Address);
        }
        return choices.Count == 1 ? choices[0] : null;
    }

    private static bool AddressReady(IPAddress address)
    {
        if (address == null) return false;
        if (IPAddress.IsLoopback(address)) return true;
        foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
            if (nic.OperationalStatus == OperationalStatus.Up)
                foreach (var entry in nic.GetIPProperties().UnicastAddresses)
                    if (entry.Address.Equals(address)) return true;
        return false;
    }

    private static bool PortOccupied(int port)
    {
        using (var client = new TcpClient())
        {
            try
            {
                var result = client.BeginConnect(IPAddress.Loopback, port, null, null);
                using (var handle = result.AsyncWaitHandle)
                {
                    if (!handle.WaitOne(600)) return false;
                    client.EndConnect(result);
                    return true;
                }
            }
            catch (SocketException) { return false; }
        }
    }

    private static void ReadConfig(string path, ref string bind, ref int port)
    {
        if (!File.Exists(path)) return;
        var keys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string raw in File.ReadAllLines(path))
        {
            string line = raw.Trim();
            if (line.Length == 0 || line.StartsWith("#")) continue;
            int eq = line.IndexOf('=');
            if (eq < 1) throw new FormatException("Expected key=value in reactor.conf");
            string key = line.Substring(0, eq).Trim(), value = line.Substring(eq + 1).Trim();
            if (!keys.Add(key)) throw new FormatException("Duplicate configuration key: " + key);
            if (String.Equals(key, "bind", StringComparison.OrdinalIgnoreCase)) bind = value;
            else if (String.Equals(key, "port", StringComparison.OrdinalIgnoreCase))
            {
                if (!Int32.TryParse(value, out port)) throw new FormatException("Invalid port");
            }
            else throw new FormatException("Unknown configuration key: " + key);
        }
    }

    public static int Main(string[] args)
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string bind = "127.0.0.1"; int port = 8766;
        IPAddress address = null;
        bool automatic;
        try
        {
            ReadConfig(Path.Combine(root, "reactor.conf"), ref bind, ref port);
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--bind" && i + 1 < args.Length) bind = args[++i];
                else if (args[i] == "--port" && i + 1 < args.Length && Int32.TryParse(args[++i], out port)) { }
                else throw new ArgumentException("Use --bind <auto or local IPv4> and --port <1024-65535>");
            }
            automatic = String.Equals(bind, "auto", StringComparison.OrdinalIgnoreCase);
            if (port < 1024 || port > 65535) throw new FormatException("Port must be 1024-65535");
            if (!automatic && (!IPAddress.TryParse(bind, out address) || address.AddressFamily != AddressFamily.InterNetwork ||
                !(address.Equals(IPAddress.Loopback) || PrivateAddress(address)))) throw new FormatException("Use 127.0.0.1, auto, or a private IPv4 address assigned to this PC");
        }
        catch (Exception ex)
        {
            try { File.WriteAllText(Path.Combine(root, "REACTOR-config-error.log"), ex.Message); } catch { }
            return 1;
        }
        using (var mutex = new Mutex(false, @"Local\AIDA64_REACTOR_" + port))
        {
            bool own = false;
            try { own = mutex.WaitOne(0); } catch (AbandonedMutexException) { own = true; }
            if (!own) return 0;
            try
            {
                if (PortOccupied(port)) return 0;
                using (var log = new StreamWriter(Path.Combine(root, "REACTOR-background.log"), false))
                {
                    log.AutoFlush = true; Console.SetOut(log); Console.SetError(log);
                    log.WriteLine(DateTime.Now.ToString("s") + " AIDA64-REACTOR");
                    for (int attempt = 0; ; attempt++)
                    {
                        if (automatic) address = SelectAddress();
                        if (AddressReady(address)) break;
                        if (attempt == 0 || attempt % 12 == 0) log.WriteLine("Waiting for a private LAN IPv4. Specify the desired interface address in reactor.conf if auto is ambiguous.");
                        Thread.Sleep(5000);
                        if (PortOccupied(port)) return 0;
                    }
                    if (PortOccupied(port)) return 0;
                    try { return Reactor.Main(new string[] { "--bind", address.ToString(), "--port", port.ToString() }); }
                    catch (Exception ex) { log.WriteLine(ex); return 1; }
                }
            }
            finally { mutex.ReleaseMutex(); }
        }
    }
}
