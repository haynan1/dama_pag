package app.dama.campanha.room;

import java.io.IOException;

/**
 * Uma conversa com quem entrou na sala, mensagem a mensagem, sem saber o meio: linhas no TCP do
 * app ({@link LineChannel}) ou quadros de texto no WebSocket dos navegadores
 * ({@link WebSocketChannel}). O handshake e a partida usam só isto.
 */
interface Channel {

    /** Próxima mensagem; {@code null} quando o outro lado encerrou. */
    String read() throws IOException;

    /** Envia uma mensagem inteira. Seguro entre threads. */
    void write(String message) throws IOException;

    /** Teto de bytes por mensagem recebida (curto no handshake, o da partida depois). */
    void limit(int maxBytes);

    /** Despedida educada, se o meio tiver uma (quadro de fechamento). Nunca lança. */
    void goodbye(int code);
}
