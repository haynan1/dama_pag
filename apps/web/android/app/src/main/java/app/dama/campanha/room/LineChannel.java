package app.dama.campanha.room;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/** O app: uma linha UTF-8 por mensagem (ver {@link RoomHandshake}). */
final class LineChannel implements Channel {

    private final LineReader reader;
    private final OutputStream out;

    LineChannel(LineReader reader, OutputStream out) {
        this.reader = reader;
        this.out = out;
    }

    @Override
    public String read() throws IOException {
        return reader.readLine();
    }

    @Override
    public synchronized void write(String message) throws IOException {
        out.write(message.getBytes(StandardCharsets.UTF_8));
        out.write('\n');
        out.flush();
    }

    @Override
    public void limit(int maxBytes) {
        reader.setMaxBytes(maxBytes);
    }

    @Override
    public void goodbye(int code) {
        // TCP puro: fechar o socket já diz tudo.
    }
}
