package app.dama.campanha.room;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/**
 * Lê linhas UTF-8 terminadas em {@code \n} com tamanho máximo: um par que manda bytes sem nunca
 * quebrar a linha não esgota a memória — a conexão cai antes.
 */
public final class LineReader {

    /** A linha passou do limite: a conexão deve ser encerrada. */
    public static final class TooLong extends IOException {
        TooLong(int max) {
            super("Linha maior que " + max + " bytes");
        }
    }

    private final InputStream in;
    private int max;
    private final byte[] buffer = new byte[8192];
    private int pos;
    private int len;

    public LineReader(InputStream in, int maxBytes) {
        this.in = in;
        this.max = maxBytes;
    }

    /**
     * Troca o limite sem perder o que já foi lido adiante: o handshake usa um teto curto e a
     * conversa que vem depois, o dela.
     */
    public void setMaxBytes(int maxBytes) {
        this.max = maxBytes;
    }

    /**
     * O fluxo a partir do ponto em que as linhas acabaram: primeiro o que já foi lido adiante,
     * depois o resto da conexão. É por onde o WebSocket continua depois do cabeçalho HTTP.
     */
    public InputStream rest() {
        return new InputStream() {
            @Override
            public int read() throws IOException {
                if (pos < len) return buffer[pos++] & 0xff;
                return in.read();
            }

            @Override
            public int read(byte[] b, int off, int n) throws IOException {
                if (n == 0) return 0;
                if (pos < len) {
                    int k = Math.min(n, len - pos);
                    System.arraycopy(buffer, pos, b, off, k);
                    pos += k;
                    return k;
                }
                return in.read(b, off, n);
            }
        };
    }

    /** Próxima linha sem o terminador ({@code \r\n} ou {@code \n}); {@code null} no fim do fluxo. */
    public String readLine() throws IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream(256);
        for (;;) {
            if (pos == len) {
                len = in.read(buffer);
                pos = 0;
                if (len <= 0) {
                    len = 0;
                    // Fim no meio de uma linha: o par caiu, a linha incompleta não vale.
                    return null;
                }
            }
            int start = pos;
            while (pos < len && buffer[pos] != '\n') pos++;
            line.write(buffer, start, pos - start);
            if (line.size() > max) throw new TooLong(max);
            if (pos < len) {
                pos++; // consome o \n
                byte[] bytes = line.toByteArray();
                int n = bytes.length;
                if (n > 0 && bytes[n - 1] == '\r') n--;
                return new String(bytes, 0, n, StandardCharsets.UTF_8);
            }
        }
    }
}
