package app.dama.campanha.room;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** Servidor e cliente de verdade, por loopback (liberado só aqui, pela política de teste). */
public class RoomServerTest {

    private static final String CODE = "ABC234";
    private static final String BIA = "aparelho-da-bia-0001";

    private final BlockingQueue<String> events = new LinkedBlockingQueue<>();
    private RoomServer server;
    private PeerPolicy policy;

    @Before
    public void open() throws IOException {
        policy = new PeerPolicy(true, System::currentTimeMillis);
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
        }, policy, null);
    }

    @After
    public void close() {
        server.stop();
    }

    private String next() throws InterruptedException {
        String e = events.poll(5, TimeUnit.SECONDS);
        assertNotNull("evento esperado não chegou", e);
        return e;
    }

    private static final class Inbox implements RoomClient.Listener {
        final BlockingQueue<String> lines = new LinkedBlockingQueue<>();
        volatile boolean closed;

        @Override
        public void onMessage(String line) {
            lines.add(line);
        }

        @Override
        public void onClosed() {
            closed = true;
            lines.add("<closed>");
        }
    }

    private RoomClient join(String code, String device, Inbox inbox) throws RoomClient.JoinError {
        return RoomClient.join("127.0.0.1", server.port(), code, device, "Bia", policy, inbox);
    }

    @Test
    public void entraTrocaMensagensNosDoisSentidosESai() throws Exception {
        Inbox inbox = new Inbox();
        RoomClient client = join(CODE, BIA, inbox);
        String peerEvent = next();
        assertTrue(peerEvent, peerEvent.matches("peer p\\d+ " + BIA + " Bia"));
        String peer = peerEvent.split(" ")[1];

        assertTrue(client.send("{\"type\":\"ping\"}"));
        assertEquals("msg " + peer + " {\"type\":\"ping\"}", next());
        assertTrue(server.send(peer, "{\"type\":\"pong\"}"));
        assertEquals("{\"type\":\"pong\"}", inbox.lines.poll(5, TimeUnit.SECONDS));

        assertFalse("quebra de linha não passa", client.send("a\nb"));
        client.close();
        assertEquals("closed " + peer, next());
        assertFalse(server.send(peer, "x"));
    }

    @Test
    public void codigoErradoNaoChegaAoJavascriptEBloqueiaDepoisDeCinco() throws Exception {
        for (int i = 0; i < PeerPolicy.PER_ADDRESS; i++) {
            try {
                join("ABC235", BIA, new Inbox());
                fail("código errado entrou");
            } catch (RoomClient.JoinError e) {
                assertEquals("code", e.reason);
            }
        }
        try {
            join(CODE, BIA, new Inbox());
            fail("bloqueio não valeu");
        } catch (RoomClient.JoinError e) {
            assertEquals("blocked", e.reason);
        }
        assertNull("nada chegou ao JavaScript", events.poll(300, TimeUnit.MILLISECONDS));
    }

    @Test
    public void mesmoAparelhoVoltandoDerrubaAConexaoAntiga() throws Exception {
        Inbox first = new Inbox();
        join(CODE, BIA, first);
        String a = next().split(" ")[1];
        Inbox second = new Inbox();
        RoomClient again = join(CODE, BIA, second);
        // A antiga sai (closed) e a nova entra (peer), em qualquer ordem.
        String e1 = next();
        String e2 = next();
        assertTrue(e1 + " / " + e2, (e1 + e2).contains("closed " + a) && (e1 + e2).contains("peer p"));
        assertEquals("<closed>", first.lines.poll(5, TimeUnit.SECONDS));
        assertFalse(again.isClosed());
        again.close();
    }

    @Test
    public void quemNaoFalaOProtocoloSaiSemAutenticar() throws Exception {
        try (Socket raw = new Socket("127.0.0.1", server.port())) {
            BufferedReader in = new BufferedReader(new InputStreamReader(raw.getInputStream(), StandardCharsets.UTF_8));
            OutputStream out = raw.getOutputStream();
            out.write("DAMA1 JOIN\n".getBytes(StandardCharsets.UTF_8));
            out.flush();
            assertTrue(in.readLine().startsWith("DAMA1 CHALLENGE "));
            out.write("DAMA1 HELLO qualquer-coisa\n".getBytes(StandardCharsets.UTF_8));
            out.flush();
            assertEquals("DAMA1 DENIED version", in.readLine());
            assertNull(in.readLine());
        }
        // Nem o app nem um navegador: a porta fecha sem dizer nada.
        try (Socket raw = new Socket("127.0.0.1", server.port())) {
            raw.getOutputStream().write("SSH-2.0-OpenSSH\n".getBytes(StandardCharsets.UTF_8));
            BufferedReader in = new BufferedReader(new InputStreamReader(raw.getInputStream(), StandardCharsets.UTF_8));
            assertNull(in.readLine());
        }
        assertNull(events.poll(300, TimeUnit.MILLISECONDS));
    }

    @Test
    public void linhaGrandeDemaisDerrubaOVisitante() throws Exception {
        Inbox inbox = new Inbox();
        RoomClient client = join(CODE, BIA, inbox);
        String peer = next().split(" ")[1];
        // O cliente recusa enviar acima do teto; um par malicioso enviaria assim mesmo — simula.
        assertFalse(client.send("x".repeat(RoomServer.MAX_GUEST_LINE + 1)));
        client.close();
        assertEquals("closed " + peer, next());

        try (Socket raw = new Socket("127.0.0.1", server.port())) {
            BufferedReader in = new BufferedReader(new InputStreamReader(raw.getInputStream(), StandardCharsets.UTF_8));
            OutputStream out = raw.getOutputStream();
            out.write("DAMA1 JOIN\n".getBytes(StandardCharsets.UTF_8));
            out.flush();
            String nonce = RoomHandshake.parseChallenge(in.readLine());
            out.write((RoomHandshake.helloLine(CODE, nonce, "aparelho-hostil-0001", "Eva") + "\n").getBytes(StandardCharsets.UTF_8));
            out.flush();
            assertEquals("DAMA1 OK", in.readLine());
            String hostile = next().split(" ")[1];
            out.write(("x".repeat(RoomServer.MAX_GUEST_LINE * 2) + "\n").getBytes(StandardCharsets.UTF_8));
            out.flush();
            assertEquals("closed " + hostile, next());
        }
    }

    @Test
    public void ritmoAcimaDoLimiteEDescartado() throws Exception {
        Inbox inbox = new Inbox();
        RoomClient client = join(CODE, BIA, inbox);
        String peer = next().split(" ")[1];
        for (int i = 0; i < 200; i++) client.send("{\"n\":" + i + "}");
        int received = 0;
        while (events.poll(400, TimeUnit.MILLISECONDS) != null) received++;
        assertTrue("recebidas: " + received, received >= 30 && received < 60);
        client.close();
        assertNotNull(peer);
    }

    @Test
    public void umEnderecoNaoOcupaTodasAsVagasDeHandshake() throws Exception {
        Socket[] held = new Socket[RoomServer.MAX_PENDING_PER_ADDRESS];
        for (int i = 0; i < held.length; i++) held[i] = new Socket("127.0.0.1", server.port());
        try (Socket extra = new Socket("127.0.0.1", server.port())) {
            BufferedReader in = new BufferedReader(new InputStreamReader(extra.getInputStream(), StandardCharsets.UTF_8));
            assertNull("conexão pendente além do teto do endereço é fechada", in.readLine());
        } finally {
            for (Socket h : held) h.close();
        }
        // Liberadas as vagas, o convidado entra normalmente.
        Thread.sleep(200);
        RoomClient client = join(CODE, BIA, new Inbox());
        assertTrue(next().startsWith("peer "));
        client.close();
    }

    @Test
    public void clienteSoConectaNaRedeLocal() {
        PeerPolicy strict = new PeerPolicy();
        for (String host : new String[] {"8.8.8.8", "127.0.0.1", "exemplo.com"}) {
            try {
                RoomClient.join(host, 5811, CODE, BIA, "Bia", strict, new Inbox());
                fail("conectou fora da rede local: " + host);
            } catch (RoomClient.JoinError e) {
                assertEquals("not-local", e.reason);
            }
        }
    }
}
