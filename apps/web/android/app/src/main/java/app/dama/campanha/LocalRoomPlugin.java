package app.dama.campanha;

import android.app.Activity;
import android.content.Context;
import android.content.res.AssetManager;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.view.WindowManager;
import app.dama.campanha.room.LanAddress;
import app.dama.campanha.room.PeerPolicy;
import app.dama.campanha.room.RoomClient;
import app.dama.campanha.room.RoomServer;
import app.dama.campanha.room.RoomWeb;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Sala de duas pessoas sem computador: um celular hospeda (RoomServer + anúncio na rede via NSD)
 * e o outro entra — pelo app (descoberta + RoomClient) ou por qualquer navegador da Wi-Fi, que
 * recebe da própria sala a página de quem visita (pasta {@code public/sala} do APK). A partida
 * continua sendo arbitrada pelo servidor embutido do anfitrião; aqui só passam mensagens JSON,
 * opacas para o nativo.
 *
 * Segurança fica no pacote {@code room} (Java puro, testado na JVM): rede local apenas, código
 * da sala nunca trafega (desafio HMAC), tentativas e ritmo limitados. O anúncio na rede leva só o
 * nome de quem hospeda — nunca o código.
 */
@CapacitorPlugin(name = "LocalRoom")
public class LocalRoomPlugin extends Plugin {

    private static final String SERVICE_TYPE = "_dama._tcp";

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    /** Regras de rede para o cliente (só endereço local). As tentativas de código são por sala. */
    private final PeerPolicy clientPolicy = new PeerPolicy();

    private RoomServer server;
    private NsdManager.RegistrationListener registration;
    private NsdManager.DiscoveryListener discovery;
    private WifiManager.MulticastLock multicast;
    private final Deque<NsdServiceInfo> toResolve = new ArrayDeque<>();
    private boolean resolving;
    private RoomClient client;

    // ---------------------------------------------------------------- anfitrião

    @PluginMethod
    public void host(PluginCall call) {
        String code = call.getString("code");
        String hostName = call.getString("hostName", "Dama");
        io.execute(() -> {
            synchronized (this) {
                stopHostingLocked();
                try {
                    // Política nova a cada sala: o limite de tentativas erradas vale só para ela.
                    server = RoomServer.start(
                        code, RoomServer.DEFAULT_PORT, hostListener(), new PeerPolicy(), guestPage());
                } catch (IllegalArgumentException e) {
                    call.reject("Código de sala inválido", "invalid");
                    return;
                } catch (IOException e) {
                    call.reject("Não foi possível abrir a sala neste aparelho", "unavailable");
                    return;
                }
                advertise(hostName, server.port());
                keepScreenOn(true);
                JSObject res = new JSObject();
                res.put("port", server.port());
                JSArray addresses = new JSArray();
                for (String a : LanAddress.localIpv4(clientPolicy)) addresses.put(a);
                res.put("addresses", addresses);
                call.resolve(res);
            }
        });
    }

    /** Teto por arquivo da página de visita: o maior pedaço do bundle tem poucas centenas de KB. */
    private static final int MAX_PAGE_FILE = 4 << 20;

    private final Map<String, byte[]> pageCache = new ConcurrentHashMap<>();

    /**
     * Arquivos da página de visita, dentro do APK (imutáveis enquanto o app não atualiza: ficam em
     * memória depois da primeira leitura). {@link RoomWeb#resolve} já garantiu que o caminho não
     * sai da pasta.
     */
    private RoomWeb.Files guestPage() {
        AssetManager assets = getContext().getAssets();
        return path -> {
            byte[] cached = pageCache.get(path);
            if (cached != null) return cached;
            try (InputStream in = assets.open("public/sala/" + path)) {
                ByteArrayOutputStream out = new ByteArrayOutputStream(16 * 1024);
                byte[] buf = new byte[16 * 1024];
                for (int n; (n = in.read(buf)) > 0; ) {
                    out.write(buf, 0, n);
                    if (out.size() > MAX_PAGE_FILE) return null;
                }
                byte[] bytes = out.toByteArray();
                pageCache.put(path, bytes);
                return bytes;
            } catch (FileNotFoundException missing) {
                return null;
            }
        };
    }

    @PluginMethod
    public void stopHosting(PluginCall call) {
        io.execute(() -> {
            synchronized (this) {
                stopHostingLocked();
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void sendToPeer(PluginCall call) {
        RoomServer s = server;
        String peer = call.getString("peer");
        String data = call.getString("data");
        boolean ok = s != null && peer != null && s.send(peer, data);
        JSObject res = new JSObject();
        res.put("sent", ok);
        call.resolve(res);
    }

    @PluginMethod
    public void closePeer(PluginCall call) {
        RoomServer s = server;
        String peer = call.getString("peer");
        if (s != null && peer != null) s.close(peer);
        call.resolve();
    }

    private RoomServer.Listener hostListener() {
        return new RoomServer.Listener() {
            @Override
            public void onPeer(String peer, String device, String name) {
                JSObject e = new JSObject();
                e.put("peer", peer);
                e.put("device", device);
                e.put("name", name);
                notifyListeners("peer", e);
            }

            @Override
            public void onMessage(String peer, String line) {
                JSObject e = new JSObject();
                e.put("peer", peer);
                e.put("data", line);
                notifyListeners("peerMessage", e);
            }

            @Override
            public void onClosed(String peer) {
                JSObject e = new JSObject();
                e.put("peer", peer);
                notifyListeners("peerClosed", e);
            }
        };
    }

    private void stopHostingLocked() {
        if (server != null) {
            server.stop();
            server = null;
        }
        if (registration != null) {
            try {
                nsd().unregisterService(registration);
            } catch (IllegalArgumentException ignored) {
                // já não estava registrado
            }
            registration = null;
        }
        keepScreenOn(false);
    }

    private void advertise(String hostName, int port) {
        NsdServiceInfo info = new NsdServiceInfo();
        info.setServiceName(serviceName(hostName));
        info.setServiceType(SERVICE_TYPE);
        info.setPort(port);
        info.setAttribute("v", "1");
        registration = new NsdManager.RegistrationListener() {
            @Override
            public void onServiceRegistered(NsdServiceInfo info) {}

            @Override
            public void onRegistrationFailed(NsdServiceInfo info, int error) {
                // Sem anúncio a sala continua aberta: quem entra digita o endereço mostrado na tela.
            }

            @Override
            public void onServiceUnregistered(NsdServiceInfo info) {}

            @Override
            public void onUnregistrationFailed(NsdServiceInfo info, int error) {}
        };
        try {
            nsd().registerService(info, NsdManager.PROTOCOL_DNS_SD, registration);
        } catch (RuntimeException e) {
            registration = null;
        }
    }

    /** "Dama · Ana", no máximo 63 bytes (limite de um rótulo DNS-SD), sem caracteres de controle. */
    static String serviceName(String hostName) {
        StringBuilder name = new StringBuilder("Dama · ");
        String clean = hostName == null ? "" : hostName.replaceAll("[\\p{Cntrl}\\p{Cf}]", "").trim();
        for (int i = 0; i < clean.length(); ) {
            int cp = clean.codePointAt(i);
            String next = new String(Character.toChars(cp));
            if ((name + next).getBytes(StandardCharsets.UTF_8).length > 63) break;
            name.append(next);
            i += Character.charCount(cp);
        }
        return name.toString().trim();
    }

    private void keepScreenOn(boolean on) {
        Activity activity = getActivity();
        if (activity == null) return;
        activity.runOnUiThread(() -> {
            if (on) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
    }

    // ---------------------------------------------------------------- descoberta

    @PluginMethod
    public void discover(PluginCall call) {
        io.execute(() -> {
            synchronized (this) {
                stopDiscoveryLocked();
                acquireMulticast();
                discovery = new NsdManager.DiscoveryListener() {
                    @Override
                    public void onDiscoveryStarted(String type) {}

                    @Override
                    public void onDiscoveryStopped(String type) {}

                    @Override
                    public void onStartDiscoveryFailed(String type, int error) {
                        notifyListeners("discoveryFailed", new JSObject());
                    }

                    @Override
                    public void onStopDiscoveryFailed(String type, int error) {}

                    @Override
                    public void onServiceFound(NsdServiceInfo info) {
                        enqueueResolve(info);
                    }

                    @Override
                    public void onServiceLost(NsdServiceInfo info) {
                        JSObject e = new JSObject();
                        e.put("id", info.getServiceName());
                        notifyListeners("roomLost", e);
                    }
                };
                try {
                    nsd().discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, discovery);
                } catch (RuntimeException e) {
                    discovery = null;
                    call.reject("Busca na rede indisponível", "unavailable");
                    return;
                }
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void stopDiscovery(PluginCall call) {
        io.execute(() -> {
            synchronized (this) {
                stopDiscoveryLocked();
            }
            call.resolve();
        });
    }

    private void stopDiscoveryLocked() {
        if (discovery != null) {
            try {
                nsd().stopServiceDiscovery(discovery);
            } catch (IllegalArgumentException ignored) {
                // já parada
            }
            discovery = null;
        }
        toResolve.clear();
        releaseMulticast();
    }

    /** Uma resolução por vez: o NsdManager antigo recusa resoluções simultâneas. */
    private synchronized void enqueueResolve(NsdServiceInfo info) {
        toResolve.add(info);
        if (!resolving) resolveNext();
    }

    @SuppressWarnings("deprecation")
    private synchronized void resolveNext() {
        NsdServiceInfo next = toResolve.poll();
        if (next == null || discovery == null) {
            resolving = false;
            return;
        }
        resolving = true;
        nsd().resolveService(next, new NsdManager.ResolveListener() {
            @Override
            public void onResolveFailed(NsdServiceInfo info, int error) {
                resolveNext();
            }

            @Override
            public void onServiceResolved(NsdServiceInfo info) {
                InetAddress host = info.getHost();
                if (host != null && clientPolicy.isLocal(host)) {
                    JSObject e = new JSObject();
                    e.put("id", info.getServiceName());
                    e.put("name", info.getServiceName().replaceFirst("^Dama · ", ""));
                    e.put("host", host.getHostAddress());
                    e.put("port", info.getPort());
                    notifyListeners("roomFound", e);
                }
                resolveNext();
            }
        });
    }

    private void acquireMulticast() {
        if (multicast != null) return;
        WifiManager wifi = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wifi == null) return;
        multicast = wifi.createMulticastLock("dama-room");
        multicast.setReferenceCounted(false);
        multicast.acquire();
    }

    private void releaseMulticast() {
        if (multicast != null && multicast.isHeld()) multicast.release();
        multicast = null;
    }

    // ---------------------------------------------------------------- convidado

    @PluginMethod
    public void join(PluginCall call) {
        String host = call.getString("host");
        Integer port = call.getInt("port");
        String code = call.getString("code");
        String device = call.getString("device");
        String name = call.getString("name", "Convidado");
        // Id da tentativa, escolhido pelo JavaScript: eventos de uma conexão antiga não se misturam
        // com os da nova (a antiga avisa que fechou depois que a nova já começou).
        Integer conn = call.getInt("conn");
        if (host == null || port == null || code == null || device == null || conn == null) {
            call.reject("Dados de conexão incompletos", "version");
            return;
        }
        io.execute(() -> {
            RoomClient previous;
            synchronized (this) {
                previous = client;
                client = null;
            }
            if (previous != null) previous.close();
            try {
                RoomClient joined = RoomClient.join(host, port, code, device, name, clientPolicy, guestListener(conn));
                synchronized (this) {
                    client = joined;
                }
                call.resolve();
            } catch (RoomClient.JoinError e) {
                call.reject(e.reason, e.reason);
            }
        });
    }

    @PluginMethod
    public void sendToHost(PluginCall call) {
        RoomClient c = client;
        JSObject res = new JSObject();
        res.put("sent", c != null && c.send(call.getString("data")));
        call.resolve(res);
    }

    @PluginMethod
    public void leave(PluginCall call) {
        RoomClient c;
        synchronized (this) {
            c = client;
            client = null;
        }
        if (c != null) c.close();
        call.resolve();
    }

    private RoomClient.Listener guestListener(int conn) {
        return new RoomClient.Listener() {
            @Override
            public void onMessage(String line) {
                JSObject e = new JSObject();
                e.put("conn", conn);
                e.put("data", line);
                notifyListeners("hostMessage", e);
            }

            @Override
            public void onClosed() {
                JSObject e = new JSObject();
                e.put("conn", conn);
                notifyListeners("hostClosed", e);
            }
        };
    }

    // ---------------------------------------------------------------- ciclo de vida

    private NsdManager nsd() {
        return (NsdManager) getContext().getSystemService(Context.NSD_SERVICE);
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (this) {
            stopHostingLocked();
            stopDiscoveryLocked();
            if (client != null) client.close();
            client = null;
        }
        io.shutdownNow();
    }
}
