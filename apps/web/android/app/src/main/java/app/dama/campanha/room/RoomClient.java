package app.dama.campanha.room;

import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.TimeUnit;

/**
 * O lado de quem entra numa sala hospedada em outro celular.
 *
 * <p>Só conecta a endereços da rede local (a mesma regra do anfitrião): o JavaScript não consegue
 * usar este cliente para falar com a internet. O código da sala não trafega — vai só a prova
 * HMAC sobre o desafio do anfitrião.
 *
 * <p>Java puro, sem Android: testável na JVM (RoomServerTest).
 */
public final class RoomClient {

    public interface Listener {
        void onMessage(String line);

        void onClosed();
    }

    /** Falha ao entrar. {@code reason}: code, blocked, busy, version, unreachable, timeout, not-local. */
    public static final class JoinError extends Exception {
        public final String reason;

        JoinError(String reason) {
            super(reason);
            this.reason = reason;
        }
    }

    static final int CONNECT_MS = 5_000;
    static final int MAX_HOST_LINE = 1 << 20;
    static final int IDLE_MS = 75_000;

    private final Socket socket;
    private final OutputStream out;
    private final BlockingQueue<String> outbox = new ArrayBlockingQueue<>(256);
    private volatile boolean closed;

    private RoomClient(Socket socket, OutputStream out) {
        this.socket = socket;
        this.out = out;
    }

    /** Conecta e se autentica. Bloqueia até 10 s: chame fora da thread principal. */
    public static RoomClient join(
        String host, int port, String code, String device, String name, PeerPolicy policy, Listener listener)
        throws JoinError {
        String canonical = RoomHandshake.normalizeCode(code);
        if (canonical == null) throw new JoinError(RoomHandshake.DENIED_CODE);
        if (!RoomHandshake.isDeviceId(device) || port <= 0 || port > 65535) throw new JoinError("version");
        InetAddress address;
        try {
            // Só endereço literal ou nome .local já resolvido pelo NSD: nada de DNS da internet.
            if (!LanAddress.isLiteral(host)) throw new JoinError("not-local");
            address = InetAddress.getByName(host);
        } catch (IOException e) {
            throw new JoinError("not-local");
        }
        if (!policy.isLocal(address)) throw new JoinError("not-local");

        Socket socket = new Socket();
        try {
            socket.setTcpNoDelay(true);
            socket.setKeepAlive(true);
            socket.connect(new InetSocketAddress(address, port), CONNECT_MS);
            socket.setSoTimeout(CONNECT_MS);
            OutputStream out = new BufferedOutputStream(socket.getOutputStream());
            LineReader reader = new LineReader(socket.getInputStream(), 512);
            out.write((RoomHandshake.joinLine() + "\n").getBytes(StandardCharsets.UTF_8));
            out.flush();
            String nonce = RoomHandshake.parseChallenge(reader.readLine());
            if (nonce == null) throw new JoinError(RoomHandshake.DENIED_VERSION);
            out.write((RoomHandshake.helloLine(canonical, nonce, device, name) + "\n").getBytes(StandardCharsets.UTF_8));
            out.flush();
            String reason = RoomHandshake.parseVerdict(reader.readLine());
            if (reason != null) throw new JoinError(reason);

            socket.setSoTimeout(IDLE_MS);
            reader.setMaxBytes(MAX_HOST_LINE);
            RoomClient client = new RoomClient(socket, out);
            client.start(reader, listener);
            return client;
        } catch (SocketTimeoutException e) {
            RoomServer.closeQuietly(socket);
            throw new JoinError("timeout");
        } catch (IOException e) {
            RoomServer.closeQuietly(socket);
            throw new JoinError("unreachable");
        } catch (JoinError e) {
            RoomServer.closeQuietly(socket);
            throw e;
        }
    }

    private void start(LineReader reader, Listener listener) {
        Thread readerThread = new Thread(() -> {
            try {
                for (;;) {
                    String line = reader.readLine();
                    if (line == null || closed) break;
                    if (!line.isEmpty()) listener.onMessage(line);
                }
            } catch (IOException ignored) {
                // queda, silêncio longo ou linha grande demais
            } finally {
                close();
                listener.onClosed();
            }
        }, "dama-room-client-read");
        readerThread.setDaemon(true);
        readerThread.start();

        Thread writer = new Thread(() -> {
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
        }, "dama-room-client-write");
        writer.setDaemon(true);
        writer.start();
    }

    public boolean send(String line) {
        if (closed || line == null || line.indexOf('\n') >= 0 || line.length() > RoomServer.MAX_GUEST_LINE) {
            return false;
        }
        return outbox.offer(line);
    }

    public boolean isClosed() {
        return closed;
    }

    public void close() {
        if (closed) return;
        closed = true;
        RoomServer.closeQuietly(socket);
    }
}
