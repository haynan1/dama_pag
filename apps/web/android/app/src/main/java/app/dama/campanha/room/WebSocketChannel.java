package app.dama.campanha.room;

import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;

/**
 * WebSocket (RFC 6455) do lado do servidor, só o que a sala usa: mensagens de texto inteiras.
 *
 * <p>Recusa, fechando com o código certo: quadro sem máscara (todo navegador mascara), bits
 * reservados, mensagem fragmentada ou binária, controle maior que 125 bytes, texto que não é UTF-8
 * válido e qualquer mensagem acima do teto — que é conferido antes de alocar o corpo.
 */
final class WebSocketChannel implements Channel {

    /** Violação do protocolo: a conexão fecha com {@link #code}. */
    static final class Violation extends IOException {
        final int code;

        Violation(int code, String message) {
            super(message);
            this.code = code;
        }
    }

    static final int CLOSE_NORMAL = 1000;
    static final int CLOSE_GOING_AWAY = 1001;
    static final int CLOSE_PROTOCOL = 1002;
    static final int CLOSE_UNSUPPORTED = 1003;
    static final int CLOSE_INVALID_TEXT = 1007;
    static final int CLOSE_TOO_BIG = 1009;

    private static final int OP_CONTINUATION = 0x0;
    private static final int OP_TEXT = 0x1;
    private static final int OP_BINARY = 0x2;
    private static final int OP_CLOSE = 0x8;
    private static final int OP_PING = 0x9;
    private static final int OP_PONG = 0xA;

    private final DataInputStream in;
    private final OutputStream out;
    private volatile int max;
    private boolean closeSent;

    WebSocketChannel(InputStream in, OutputStream out, int maxBytes) {
        this.in = new DataInputStream(in);
        this.out = out;
        this.max = maxBytes;
    }

    @Override
    public String read() throws IOException {
        for (;;) {
            int b0 = in.read();
            if (b0 < 0) return null;
            int b1 = in.readUnsignedByte();
            boolean fin = (b0 & 0x80) != 0;
            int opcode = b0 & 0x0F;
            if ((b0 & 0x70) != 0) throw new Violation(CLOSE_PROTOCOL, "bits reservados");
            if ((b1 & 0x80) == 0) throw new Violation(CLOSE_PROTOCOL, "quadro sem máscara");
            long length = b1 & 0x7F;
            if (length == 126) length = in.readUnsignedShort();
            else if (length == 127) length = in.readLong();
            boolean control = opcode >= 0x8;
            if (control && (length > 125 || !fin)) throw new Violation(CLOSE_PROTOCOL, "controle inválido");
            if (length < 0 || length > (control ? 125 : max)) {
                throw new Violation(CLOSE_TOO_BIG, "mensagem maior que " + max + " bytes");
            }
            byte[] mask = new byte[4];
            in.readFully(mask);
            byte[] payload = new byte[(int) length];
            in.readFully(payload);
            for (int i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];

            switch (opcode) {
                case OP_TEXT:
                    if (!fin) throw new Violation(CLOSE_UNSUPPORTED, "mensagem fragmentada");
                    return decode(payload);
                case OP_CLOSE:
                    goodbye(CLOSE_NORMAL);
                    return null;
                case OP_PING:
                    frame(OP_PONG, payload);
                    continue;
                case OP_PONG:
                    continue;
                case OP_CONTINUATION:
                case OP_BINARY:
                default:
                    throw new Violation(CLOSE_UNSUPPORTED, "só mensagens de texto inteiras");
            }
        }
    }

    @Override
    public void write(String message) throws IOException {
        frame(OP_TEXT, message.getBytes(StandardCharsets.UTF_8));
    }

    @Override
    public void limit(int maxBytes) {
        this.max = maxBytes;
    }

    @Override
    public void goodbye(int code) {
        try {
            synchronized (this) {
                if (closeSent) return;
                closeSent = true;
            }
            frame(OP_CLOSE, new byte[] {(byte) (code >> 8), (byte) code});
        } catch (IOException ignored) {
            // o outro lado já foi
        }
    }

    private synchronized void frame(int opcode, byte[] payload) throws IOException {
        if (closeSent && opcode != OP_CLOSE) throw new IOException("conexão encerrada");
        int n = payload.length;
        out.write(0x80 | opcode);
        if (n < 126) {
            out.write(n);
        } else if (n <= 0xFFFF) {
            out.write(126);
            out.write(n >>> 8);
            out.write(n);
        } else {
            out.write(127);
            for (int shift = 56; shift >= 0; shift -= 8) out.write((int) ((long) n >>> shift));
        }
        out.write(payload);
        out.flush();
    }

    private static String decode(byte[] payload) throws Violation {
        try {
            return StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(payload))
                .toString();
        } catch (CharacterCodingException e) {
            throw new Violation(CLOSE_INVALID_TEXT, "texto inválido");
        }
    }
}
