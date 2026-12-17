package app.dama.campanha.room;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** A sala vista por um navegador: página, WebSocket e as mesmas regras de entrada do app. */
public class RoomWebTest {

    private static final String CODE = "ABC234";
    private static final String DEVICE = "navegador-do-pc-0001";
    private static final byte[] PAGE = "<!doctype html><title>Sala</title>".getBytes(StandardCharsets.UTF_8);
    private static final byte[] SCRIPT = "console.log(1)".getBytes(StandardCharsets.UTF_8);

    private final BlockingQueue<String> events = new LinkedBlockingQueue<>();
    private RoomServer server;

    @Before
    public void open() throws IOException {
        Map<String, byte[]> files = Map.of("sala.html", PAGE, "assets/app-1a2b.js", SCRIPT);
        server = RoomServer.start(CODE, 0, new RoomServer.Listener() {
            @Override
            public void onPeer(String peer, String device, String name) {
                events.add("peer " + peer + " " + device + " " + name);
            }

            @Override
            public void onMessage(String peer, String line) {
                events.add("msg " + peer + " " + line);
            }

            @Override
            public void onClosed(String peer) {
                events.add("closed " + peer);
            }
        }, new PeerPolicy(true, System::currentTimeMillis), files::get);
    }

    @After
    public void close() {
        server.stop();
    }

    private String host() {
        return "127.0.0.1:" + server.port();
    }

    private String next() throws InterruptedException {
        String e = events.poll(5, TimeUnit.SECONDS);
        assertNotNull("evento esperado não chegou", e);
        return e;
    }

    // ------------------------------------------------------------ HTTP simples

    private static final class Response {
        final String head;
        final byte[] body;

        Response(String head, byte[] body) {
            this.head = head;
            this.body = body;
        }

        int status() {
            return Integer.parseInt(head.substring(9, 12));
        }
    }

    private Response get(String request) throws IOException {
        try (Socket s = new Socket("127.0.0.1", server.port())) {
            s.getOutputStream().write(request.getBytes(StandardCharsets.UTF_8));
            s.getOutputStream().flush();
            byte[] all = s.getInputStream().readAllBytes();
            String text = new String(all, StandardCharsets.ISO_8859_1);
            int split = text.indexOf("\r\n\r\n");
            byte[] body = new byte[all.length - split - 4];
            System.arraycopy(all, split + 4, body, 0, body.length);
            return new Response(text.substring(0, split), body);
        }
    }

    private Response get(String path, String extraHeaders) throws IOException {
        return get("GET " + path + " HTTP/1.1\r\nHost: " + host() + "\r\n" + extraHeaders + "\r\n");
    }

    @Test
    public void entregaAPaginaComCspFechada() throws Exception {
        Response r = get("/", "");
        assertEquals(200, r.status());
        assertArrayEquals(PAGE, r.body);
        assertTrue(r.head.contains("Content-Type: text/html; charset=utf-8"));
        assertTrue(r.head.contains("Cache-Control: no-store"));
        assertTrue(r.head.contains("Content-Security-Policy: default-src 'none'; script-src 'self';"));
        assertTrue(r.head.contains("connect-src 'self' ws://" + host() + ";"));
        assertTrue(r.head.contains("X-Content-Type-Options: nosniff"));
        assertTrue(r.head.contains("X-Frame-Options: DENY"));

        // Rota da página (recarregar no meio da partida) devolve a mesma página.
        assertArrayEquals(PAGE, get("/partida/abc123", "").body);

        Response js = get("/assets/app-1a2b.js", "");
        assertEquals(200, js.status());
        assertArrayEquals(SCRIPT, js.body);
        assertTrue(js.head.contains("immutable"));
    }

    @Test
    public void nadaForaDaPastaDaPagina() throws Exception {
        String[] hostile = {
            "/../shared_prefs/x.xml", "/assets/../../x.js", "/%2e%2e/x.js", "/assets\\x.js",
            "/.env", "/assets/x.exe", "/assets/nao-existe.js", "//etc/passwd",
        };
        for (String path : hostile) assertEquals(path, 404, get(path, "").status());
        assertEquals(405, get("POST / HTTP/1.1\r\nHost: " + host() + "\r\n\r\n").status());
        assertEquals(400, get("GET / HTTP/1.1\r\nHost: a b\r\n\r\n").status());
        // Nome de domínio no Host: DNS rebinding de um site de fora.
        assertEquals(400, get("GET / HTTP/1.1\r\nHost: evil.example:" + server.port() + "\r\n\r\n").status());
        assertEquals("Host repetido", 400,
            get("GET / HTTP/1.1\r\nHost: " + host() + "\r\nHost: outro\r\n\r\n").status());
        assertNull(events.poll(200, TimeUnit.MILLISECONDS));
    }

    @Test
    public void caminhosResolvidos() {
        assertEquals("sala.html", RoomWeb.resolve("/"));
        assertEquals("sala.html", RoomWeb.resolve("/partida/x1"));
        assertEquals("assets/a.css", RoomWeb.resolve("/assets/a.css"));
        assertNull(RoomWeb.resolve("/assets/../a.css"));
        assertNull(RoomWeb.resolve("/assets/.hidden.js"));
        assertNull(RoomWeb.resolve("relativo"));
        assertNull(RoomWeb.resolve(null));
    }

    // ------------------------------------------------------------ WebSocket

    private static String newKey() {
        byte[] k = new byte[16];
        new SecureRandom().nextBytes(k);
        return java.util.Base64.getEncoder().encodeToString(k);
    }

    private final class Ws implements AutoCloseable {
        final Socket socket;
        final DataInputStream in;
        final OutputStream out;

        Ws(String origin) throws IOException {
            this(host(), origin);
        }

        Ws(String hostHeader, String origin) throws IOException {
            socket = new Socket("127.0.0.1", server.port());
            socket.setSoTimeout(5000);
            out = socket.getOutputStream();
            String key = newKey();
            String req = "GET /ws HTTP/1.1\r\nHost: " + hostHeader + "\r\nUpgrade: websocket\r\n"
                + "Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: " + key + "\r\n"
                + (origin == null ? "" : "Origin: " + origin + "\r\n") + "\r\n";
            out.write(req.getBytes(StandardCharsets.UTF_8));
            out.flush();
            in = new DataInputStream(socket.getInputStream());
            String head = readHead();
            status = Integer.parseInt(head.substring(9, 12));
            if (status == 101) {
                assertTrue(head.contains("Sec-WebSocket-Accept: " + RoomWeb.acceptKey(key)));
            }
        }

        int status;

        private String readHead() throws IOException {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            while (!b.toString(StandardCharsets.ISO_8859_1).endsWith("\r\n\r\n")) {
                int c = in.read();
                if (c < 0) break;
                b.write(c);
            }
            return b.toString(StandardCharsets.ISO_8859_1);
        }

        void sendFrame(int b0, byte[] payload, boolean masked) throws IOException {
            out.write(b0);
            int n = payload.length;
            int maskBit = masked ? 0x80 : 0;
            if (n < 126) out.write(maskBit | n);
            else {
                out.write(maskBit | 126);
                out.write(n >>> 8);
                out.write(n);
            }
            byte[] mask = {1, 2, 3, 4};
            if (masked) out.write(mask);
            for (int i = 0; i < n; i++) out.write(masked ? payload[i] ^ mask[i & 3] : payload[i]);
            out.flush();
        }

        /**
         * Só o cabeçalho de um quadro que se diz grande: a sala recusa pelo tamanho declarado, antes
         * de ler (e de alocar) o corpo — mandar o corpo daria erro de escrita aqui.
         */
        void sendOversizedHeader(int length) throws IOException {
            out.write(0x81);
            out.write(0x80 | 126);
            out.write(length >>> 8);
            out.write(length);
            out.write(new byte[] {1, 2, 3, 4});
            out.flush();
        }

        void send(String text) throws IOException {
            sendFrame(0x81, text.getBytes(StandardCharsets.UTF_8), true);
        }

        /** Próximo quadro: "text:…", "close:código" ou "pong:…"; null no fim. */
        String receive() throws IOException {
            int b0 = in.read();
            if (b0 < 0) return null;
            int len = in.readUnsignedByte() & 0x7F;
            if (len == 126) len = in.readUnsignedShort();
            byte[] p = new byte[len];
            in.readFully(p);
            int op = b0 & 0x0F;
            if (op == 0x8) return "close:" + (((p[0] & 0xff) << 8) | (p[1] & 0xff));
            return (op == 0xA ? "pong:" : "text:") + new String(p, StandardCharsets.UTF_8);
        }

        String enter(String code) throws IOException {
            String challenge = receive();
            assertTrue(challenge, challenge.startsWith("text:DAMA1 CHALLENGE "));
            String nonce = RoomHandshake.parseChallenge(challenge.substring(5));
            send(RoomHandshake.helloLine(code, nonce, DEVICE, "Ana no PC"));
            return receive();
        }

        @Override
        public void close() throws IOException {
            socket.close();
        }
    }

    @Test
    public void navegadorEntraComOCodigoEConversaPorWebSocket() throws Exception {
        try (Ws ws = new Ws("http://" + host())) {
            assertEquals(101, ws.status);
            assertEquals("text:DAMA1 OK", ws.enter(CODE));
            String peerEvent = next();
            assertEquals("peer " + peerEvent.split(" ")[1] + " " + DEVICE + " Ana no PC", peerEvent);
            String peer = peerEvent.split(" ")[1];

            ws.send("{\"type\":\"ping\"}");
            assertEquals("msg " + peer + " {\"type\":\"ping\"}", next());
            assertTrue(server.send(peer, "{\"type\":\"pong\"}"));
            assertEquals("text:{\"type\":\"pong\"}", ws.receive());

            ws.sendFrame(0x89, "oi".getBytes(StandardCharsets.UTF_8), true);
            assertEquals("pong:oi", ws.receive());

            ws.sendFrame(0x88, new byte[] {0x03, (byte) 0xE8}, true);
            assertEquals("close:1000", ws.receive());
            assertEquals("closed " + peer, next());
        }
    }

    @Test
    public void codigoErradoPeloNavegadorContaNoMesmoLimite() throws Exception {
        try (Ws ws = new Ws("http://" + host())) {
            assertEquals("text:DAMA1 DENIED code", ws.enter("ABC235"));
            assertEquals("close:1000", ws.receive());
        }
        assertNull("nada chegou ao JavaScript", events.poll(200, TimeUnit.MILLISECONDS));
    }

    @Test
    public void outraPaginaNaoAbreOWebSocket() throws Exception {
        try (Ws evil = new Ws("http://site-malicioso.com")) {
            assertEquals(403, evil.status);
        }
        try (Ws none = new Ws(null)) {
            assertEquals(403, none.status);
        }
        // DNS rebinding: Host e Origin coerentes entre si, mas com nome em vez do IP da sala.
        String evil = "evil.example:" + server.port();
        try (Ws rebound = new Ws(evil, "http://" + evil)) {
            assertEquals(400, rebound.status);
        }
    }

    @Test
    public void quadrosForaDoPadraoDerrubamAConexao() throws Exception {
        // Sem máscara (nenhum navegador manda assim).
        try (Ws ws = new Ws("http://" + host())) {
            ws.receive(); // desafio
            ws.sendFrame(0x81, "x".getBytes(StandardCharsets.UTF_8), false);
            assertEquals("close:1002", ws.receive());
        }
        // Binário.
        try (Ws ws = new Ws("http://" + host())) {
            ws.receive();
            ws.sendFrame(0x82, new byte[] {1}, true);
            assertEquals("close:1003", ws.receive());
        }
        // Texto que não é UTF-8.
        try (Ws ws = new Ws("http://" + host())) {
            ws.receive();
            ws.sendFrame(0x81, new byte[] {(byte) 0xC3, (byte) 0x28}, true);
            assertEquals("close:1007", ws.receive());
        }
        // Grande demais já no handshake.
        try (Ws ws = new Ws("http://" + host())) {
            ws.receive();
            ws.sendOversizedHeader(RoomServer.MAX_HANDSHAKE_LINE + 1);
            assertEquals("close:1009", ws.receive());
        }
        assertNull(events.poll(200, TimeUnit.MILLISECONDS));
    }

    @Test
    public void mensagemAcimaDoTetoDepoisDeEntrarDerrubaOVisitante() throws Exception {
        try (Ws ws = new Ws("http://" + host())) {
            assertEquals("text:DAMA1 OK", ws.enter(CODE));
            String peer = next().split(" ")[1];
            ws.sendOversizedHeader(RoomServer.MAX_GUEST_LINE + 1);
            assertEquals("close:1009", ws.receive());
            assertEquals("closed " + peer, next());
        }
    }

    @Test
    public void appEPaginaDividemAMesmaSala() throws Exception {
        RoomClient app = RoomClient.join("127.0.0.1", server.port(), CODE, "aparelho-da-bia-0001", "Bia",
            new PeerPolicy(true, System::currentTimeMillis), new RoomClient.Listener() {
                @Override
                public void onMessage(String line) {}

                @Override
                public void onClosed() {}
            });
        assertTrue(next().startsWith("peer "));
        try (Ws ws = new Ws("http://" + host())) {
            assertEquals("text:DAMA1 OK", ws.enter(CODE));
            assertTrue(next().startsWith("peer "));
        }
        app.close();
        assertFalse(app.send("x"));
    }
}
