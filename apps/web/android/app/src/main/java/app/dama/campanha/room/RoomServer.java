package app.dama.campanha.room;

import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * A porta da sala hospedada neste celular. TCP com uma linha de texto por mensagem.
 *
 * <p>Quem chega passa por, nesta ordem: endereço da rede local ({@link PeerPolicy}), limite de
 * conexões ainda não autenticadas, desafio com o código da sala em 5 s ({@link RoomHandshake}),
 * limite de tentativas erradas. Só depois disso o JavaScript fica sabendo do visitante — bytes de
 * quem não sabe o código nunca chegam à partida.
 *
 * <p>Depois de entrar, cada visitante tem: linha de no máximo 4 KB (mesmo teto do WebSocket do
 * servidor), balde de 30 mensagens recarregando 10/s, 75 s de silêncio no máximo (o cliente manda
 * ping a cada 25 s) e uma fila de saída limitada — um visitante que não lê não trava o anfitrião.
 *
 * <p>Java puro, sem Android: testável na JVM (RoomServerTest).
 */
public final class RoomServer {

    public interface Listener {
        /** Visitante autenticado. {@code peer} identifica a conexão até {@link #onClosed}. */
        void onPeer(String peer, String device, String name);

        void onMessage(String peer, String line);

        void onClosed(String peer);
    }

    public static final int DEFAULT_PORT = 5811;
    static final int MAX_GUEST_LINE = 4096;
    static final int MAX_PENDING = 8;
    /** Um aparelho não ocupa todas as vagas de handshake: as outras ficam para quem é convidado. */
    static final int MAX_PENDING_PER_ADDRESS = 2;
    static final int MAX_PEERS = 4;
    static final int HANDSHAKE_MS = 5_000;
    static final int IDLE_MS = 75_000;
    static final int OUTBOX_LINES = 512;
    static final double BURST = 30;
    static final double REFILL_PER_MS = 10 / 1000.0;

    private final String code;
    private final Listener listener;
    private final PeerPolicy policy;
    private final ServerSocket server;
    private final Map<String, Peer> peers = new ConcurrentHashMap<>();
    private final AtomicInteger pending = new AtomicInteger();
    private final Map<String, Integer> pendingByAddress = new ConcurrentHashMap<>();
    private final AtomicInteger sequence = new AtomicInteger();
    private volatile boolean running = true;

    private RoomServer(String code, Listener listener, PeerPolicy policy, ServerSocket server) {
        this.code = code;
        this.listener = listener;
        this.policy = policy;
        this.server = server;
    }

    /**
     * Abre a sala. Tenta a porta preferida e, ocupada, deixa o sistema escolher outra (o anfitrião
     * a anuncia na rede e mostra na tela, então qualquer porta serve).
     */
    public static RoomServer start(String code, int preferredPort, Listener listener, PeerPolicy policy)
        throws IOException {
        String canonical = RoomHandshake.normalizeCode(code);
        if (canonical == null) throw new IllegalArgumentException("Código de sala inválido");
        ServerSocket socket = new ServerSocket();
        socket.setReuseAddress(true);
        try {
            socket.bind(new InetSocketAddress(preferredPort), 16);
        } catch (IOException busy) {
            socket.close();
            socket = new ServerSocket();
            socket.bind(new InetSocketAddress(0), 16);
        }
        RoomServer room = new RoomServer(canonical, listener, policy, socket);
        Thread acceptor = new Thread(room::acceptLoop, "dama-room-accept");
        acceptor.setDaemon(true);
        acceptor.start();
        return room;
    }

    public int port() {
        return server.getLocalPort();
    }

    public boolean isRunning() {
        return running;
    }

    /** Enfileira uma linha para o visitante. {@code false} se ele já saiu ou não estava lendo. */
    public boolean send(String peer, String line) {
        Peer p = peers.get(peer);
        if (p == null || line == null || line.indexOf('\n') >= 0) return false;
        if (!p.outbox.offer(line)) {
            // Fila cheia: o visitante parou de ler. Melhor derrubar do que segurar memória.
            p.close();
            return false;
        }
        return true;
    }

    public void close(String peer) {
        Peer p = peers.get(peer);
        if (p != null) p.close();
    }

    public void stop() {
        running = false;
        closeQuietly(server);
        for (Peer p : peers.values()) p.close();
    }

    private void acceptLoop() {
        while (running) {
            Socket socket;
            try {
                socket = server.accept();
            } catch (IOException e) {
                if (!running) return;
                continue;
            }
            InetAddress remote = socket.getInetAddress();
            if (!policy.isLocal(remote) || !reserve(remote.getHostAddress())) {
                closeQuietly(socket);
                continue;
            }
            Thread t = new Thread(() -> serve(socket), "dama-room-peer");
            t.setDaemon(true);
            t.start();
        }
    }

    private void serve(Socket socket) {
        String address = socket.getInetAddress().getHostAddress();
        Peer peer = null;
        try {
            socket.setTcpNoDelay(true);
            socket.setKeepAlive(true);
            socket.setSoTimeout(HANDSHAKE_MS);
            OutputStream out = new BufferedOutputStream(socket.getOutputStream());
            LineReader reader = new LineReader(socket.getInputStream(), 512);

            String nonce = RoomHandshake.newNonce();
            writeLine(out, RoomHandshake.challengeLine(nonce));
            RoomHandshake.Hello hello = RoomHandshake.parseHello(reader.readLine());
            if (hello == null) {
                writeLine(out, RoomHandshake.deniedLine(RoomHandshake.DENIED_VERSION));
                return;
            }
            if (!policy.mayTry(address)) {
                writeLine(out, RoomHandshake.deniedLine(RoomHandshake.DENIED_BLOCKED));
                return;
            }
            if (!RoomHandshake.verify(code, nonce, hello)) {
                policy.failed(address);
                writeLine(out, RoomHandshake.deniedLine(RoomHandshake.DENIED_CODE));
                return;
            }
            // O mesmo aparelho voltando (Wi-Fi oscilou): a conexão antiga sai, a nova assume.
            for (Peer p : peers.values()) if (p.device.equals(hello.device)) p.close();
            if (peers.size() >= MAX_PEERS) {
                writeLine(out, RoomHandshake.deniedLine(RoomHandshake.DENIED_BUSY));
                return;
            }
            writeLine(out, RoomHandshake.okLine());

            String id = "p" + sequence.incrementAndGet();
            peer = new Peer(id, hello.device, socket, out);
            peers.put(id, peer);
            release(address);
            socket.setSoTimeout(IDLE_MS);
            peer.startWriter();
            listener.onPeer(id, hello.device, hello.name);
            reader.setMaxBytes(MAX_GUEST_LINE);
            readLoop(peer, reader);
        } catch (IOException ignored) {
            // Queda, linha grande demais ou silêncio: a conexão termina aqui.
        } finally {
            if (peer == null) {
                release(address);
                closeQuietly(socket);
            } else {
                peer.close();
                peers.remove(peer.id, peer);
                listener.onClosed(peer.id);
            }
        }
    }

    /** Vaga de handshake: no máximo 8 ao todo e 2 por endereço. */
    private synchronized boolean reserve(String address) {
        int mine = pendingByAddress.getOrDefault(address, 0);
        if (mine >= MAX_PENDING_PER_ADDRESS || pending.get() >= MAX_PENDING) return false;
        pending.incrementAndGet();
        pendingByAddress.put(address, mine + 1);
        return true;
    }

    private synchronized void release(String address) {
        pending.decrementAndGet();
        pendingByAddress.computeIfPresent(address, (k, n) -> n <= 1 ? null : n - 1);
    }

    /** Segue no mesmo leitor do handshake, que pode ter lido adiante bytes depois do HELLO. */
    private void readLoop(Peer peer, LineReader reader) throws IOException {
        double tokens = BURST;
        long last = System.currentTimeMillis();
        for (;;) {
            String line;
            try {
                line = reader.readLine();
            } catch (SocketTimeoutException silent) {
                return;
            }
            if (line == null || !running || peer.closed) return;
            if (line.isEmpty()) continue;
            long now = System.currentTimeMillis();
            tokens = Math.min(BURST, tokens + (now - last) * REFILL_PER_MS);
            last = now;
            if (tokens < 1) continue; // acima do ritmo: descarta, como o WebSocket do servidor
            tokens--;
            listener.onMessage(peer.id, line);
        }
    }

    private static void writeLine(OutputStream out, String line) throws IOException {
        out.write(line.getBytes(StandardCharsets.UTF_8));
        out.write('\n');
        out.flush();
    }

    static void closeQuietly(java.io.Closeable c) {
        try {
            if (c != null) c.close();
        } catch (IOException ignored) {
            // nada a fazer
        }
    }

    private final class Peer {
        final String id;
        final String device;
        final Socket socket;
        final OutputStream out;
        final BlockingQueue<String> outbox = new ArrayBlockingQueue<>(OUTBOX_LINES);
        volatile boolean closed;

        Peer(String id, String device, Socket socket, OutputStream out) {
            this.id = id;
            this.device = device;
            this.socket = socket;
            this.out = out;
        }

        void startWriter() {
            Thread t = new Thread(this::writeLoop, "dama-room-write");
            t.setDaemon(true);
            t.start();
        }

        private void writeLoop() {
            try {
                while (!closed) {
                    String line = outbox.poll(1, TimeUnit.SECONDS);
                    if (line == null) continue;
                    out.write(line.getBytes(StandardCharsets.UTF_8));
                    out.write('\n');
                    if (outbox.isEmpty()) out.flush();
                }
            } catch (IOException | InterruptedException e) {
                close();
            }
        }

        void close() {
            if (closed) return;
            closed = true;
            closeQuietly(socket);
        }
    }
}
