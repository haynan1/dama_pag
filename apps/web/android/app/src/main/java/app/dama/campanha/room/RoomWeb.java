package app.dama.campanha.room;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Base64;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * A sala vista por um navegador: a página de quem entra sem o app (computador, notebook, tablet,
 * outro celular) e o WebSocket da conversa. Mesma porta do app, mesmas regras de entrada.
 *
 * <p>Só arquivos da página da sala, por lista de extensões, com caminho sem {@code ..}, sem
 * barra invertida e sem codificação percentual — nada fora da pasta dela é alcançável. Toda
 * resposta leva CSP fechada e os cabeçalhos de isolamento.
 *
 * <p>O WebSocket só é aceito da própria página ({@code Origin} igual ao endereço da sala): outra
 * aba aberta no mesmo navegador não consegue falar com a sala em nome de quem a visita.
 */
public final class RoomWeb {

    /** Onde estão os arquivos da página. {@code null} quando não existe. */
    public interface Files {
        byte[] read(String path) throws IOException;
    }

    static final String INDEX = "sala.html";
    static final String SOCKET_PATH = "/ws";
    private static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

    private static final Pattern SAFE_PATH =
        Pattern.compile("^/(?:[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}/){0,3}(?:[A-Za-z0-9_-][A-Za-z0-9._-]{0,99})?$");
    /**
     * Só IPv4 literal (o que a tela e o QR mostram). Nome de domínio é recusado: é o que fecha a
     * porta para DNS rebinding — um site de fora que fizesse o próprio nome apontar para este
     * celular teria Host e Origin coerentes entre si, mas nunca um IP no Host.
     */
    private static final String OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
    private static final Pattern HOST =
        Pattern.compile("^" + OCTET + "(?:\\." + OCTET + "){3}(?::\\d{1,5})?$");
    private static final Map<String, String> TYPES = Map.of(
        "html", "text/html; charset=utf-8",
        "js", "text/javascript; charset=utf-8",
        "css", "text/css; charset=utf-8",
        "woff2", "font/woff2",
        "svg", "image/svg+xml",
        "png", "image/png",
        "webp", "image/webp",
        "ico", "image/x-icon",
        "webmanifest", "application/manifest+json");

    private RoomWeb() {}

    /**
     * Caminho pedido → arquivo da página, ou {@code null}. Caminho sem extensão é rota da página
     * ({@code /}, {@code /partida/…}): devolve a própria página, que cuida da rota.
     */
    static String resolve(String path) {
        if (path == null || !SAFE_PATH.matcher(path).matches() || path.contains("..")) return null;
        String last = path.substring(path.lastIndexOf('/') + 1);
        int dot = last.lastIndexOf('.');
        if (dot < 0) return INDEX;
        String ext = last.substring(dot + 1).toLowerCase(Locale.ROOT);
        return TYPES.containsKey(ext) ? path.substring(1) : null;
    }

    static boolean wantsSocket(HttpRequest req) {
        return SOCKET_PATH.equals(req.path) && req.headerHas("upgrade", "websocket");
    }

    /** Responde um GET/HEAD de arquivo e encerra. */
    static void serve(HttpRequest req, OutputStream out, Files files) throws IOException {
        if (!"GET".equals(req.method) && !"HEAD".equals(req.method)) {
            plain(out, 405, "Method Not Allowed", "Allow: GET, HEAD\r\n");
            return;
        }
        String host = validHost(req.header("host"));
        String file = resolve(req.path);
        byte[] body = file == null || files == null ? null : files.read(file);
        if (host == null || body == null) {
            plain(out, host == null ? 400 : 404, host == null ? "Bad Request" : "Not Found", "");
            return;
        }
        String ext = file.substring(file.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        boolean page = INDEX.equals(file);
        StringBuilder head = new StringBuilder(512)
            .append("HTTP/1.1 200 OK\r\n")
            .append("Content-Type: ").append(TYPES.get(ext)).append("\r\n")
            .append("Content-Length: ").append(body.length).append("\r\n")
            // Arquivos com hash no nome não mudam; a página muda a cada versão do app.
            .append("Cache-Control: ").append(page ? "no-store" : "public, max-age=31536000, immutable").append("\r\n");
        if (page) head.append("Content-Security-Policy: ").append(policy(host)).append("\r\n");
        head.append(SECURITY_HEADERS).append("Connection: close\r\n\r\n");
        out.write(head.toString().getBytes(StandardCharsets.US_ASCII));
        if ("GET".equals(req.method)) out.write(body);
        out.flush();
    }

    /**
     * Confere o pedido de WebSocket e responde 101. {@code false} (já respondido com o erro) se o
     * pedido é inválido ou vem de outra página.
     */
    static boolean accept(HttpRequest req, OutputStream out) throws IOException {
        String host = validHost(req.header("host"));
        String origin = req.header("origin");
        String key = req.header("sec-websocket-key");
        if (!"GET".equals(req.method) || host == null || !req.headerHas("connection", "upgrade")
            || !"13".equals(req.header("sec-websocket-version")) || !validKey(key)) {
            plain(out, 400, "Bad Request", "Sec-WebSocket-Version: 13\r\n");
            return false;
        }
        if (origin == null || !origin.equalsIgnoreCase("http://" + host)) {
            plain(out, 403, "Forbidden", "");
            return false;
        }
        String head = "HTTP/1.1 101 Switching Protocols\r\n"
            + "Upgrade: websocket\r\n"
            + "Connection: Upgrade\r\n"
            + "Sec-WebSocket-Accept: " + acceptKey(key) + "\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.US_ASCII));
        out.flush();
        return true;
    }

    static String acceptKey(String key) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-1")
                .digest((key + WS_GUID).getBytes(StandardCharsets.US_ASCII));
            return Base64.getEncoder().encodeToString(digest);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-1 indisponível", e);
        }
    }

    static void plain(OutputStream out, int status, String reason, String extra) throws IOException {
        byte[] body = (status + " " + reason + "\n").getBytes(StandardCharsets.US_ASCII);
        String head = "HTTP/1.1 " + status + " " + reason + "\r\n"
            + "Content-Type: text/plain; charset=utf-8\r\n"
            + "Content-Length: " + body.length + "\r\n"
            + "Cache-Control: no-store\r\n"
            + extra
            + SECURITY_HEADERS
            + "Connection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.US_ASCII));
        out.write(body);
        out.flush();
    }

    private static final String SECURITY_HEADERS = "X-Content-Type-Options: nosniff\r\n"
        + "Referrer-Policy: no-referrer\r\n"
        + "X-Frame-Options: DENY\r\n"
        + "Cross-Origin-Opener-Policy: same-origin\r\n"
        + "Cross-Origin-Resource-Policy: same-origin\r\n"
        + "Permissions-Policy: camera=(), microphone=(), geolocation=()\r\n";

    /** Só a própria página: scripts, estilos e fontes daqui, conversa só com esta sala. */
    static String policy(String host) {
        return "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
            + "font-src 'self'; connect-src 'self' ws://" + host + "; manifest-src 'self'; "
            + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    }

    static String validHost(String host) {
        return host != null && HOST.matcher(host).matches() ? host : null;
    }

    private static boolean validKey(String key) {
        if (key == null || key.length() != 24) return false;
        try {
            return Base64.getDecoder().decode(key).length == 16;
        } catch (IllegalArgumentException e) {
            return false;
        }
    }
}
