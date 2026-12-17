package app.dama.campanha.room;

import java.io.IOException;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Cabeçalho de uma requisição HTTP/1.1 — o bastante para servir a página da sala e aceitar o
 * WebSocket. Sem corpo (só GET e HEAD têm uso aqui) e com tetos: 8 KB por linha, 40 campos.
 */
final class HttpRequest {

    static final int MAX_LINE = 8192;
    static final int MAX_HEADERS = 40;
    private static final Pattern REQUEST_LINE = Pattern.compile("^([A-Z]{3,7}) (/\\S{0,2047}) HTTP/1\\.[01]$");
    private static final Pattern TOKEN = Pattern.compile("^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$");

    final String method;
    /** Caminho sem a query string. */
    final String path;
    private final Map<String, String> headers;

    private HttpRequest(String method, String path, Map<String, String> headers) {
        this.method = method;
        this.path = path;
        this.headers = headers;
    }

    /** A primeira linha parece de HTTP: é um navegador, e não o app. */
    static boolean looksLikeHttp(String line) {
        return line != null && REQUEST_LINE.matcher(line).matches();
    }

    /**
     * Lê os campos depois da linha de requisição. {@code null} se algo não é HTTP válido: campo
     * malformado, repetido (Host e Origin duplicados são truque clássico) ou além do teto.
     */
    static HttpRequest read(String requestLine, LineReader reader) throws IOException {
        java.util.regex.Matcher m = REQUEST_LINE.matcher(requestLine == null ? "" : requestLine);
        if (!m.matches()) return null;
        String target = m.group(2);
        int query = target.indexOf('?');
        String path = query >= 0 ? target.substring(0, query) : target;
        int hash = path.indexOf('#');
        if (hash >= 0) path = path.substring(0, hash);

        Map<String, String> headers = new HashMap<>();
        for (int i = 0; ; i++) {
            String line = reader.readLine();
            if (line == null) return null;
            if (line.isEmpty()) break;
            if (i >= MAX_HEADERS) return null;
            int colon = line.indexOf(':');
            if (colon <= 0) return null;
            String name = line.substring(0, colon);
            if (!TOKEN.matcher(name).matches()) return null;
            String key = name.toLowerCase(Locale.ROOT);
            if (headers.containsKey(key)) return null;
            headers.put(key, line.substring(colon + 1).trim());
        }
        return new HttpRequest(m.group(1), path, headers);
    }

    /** Valor do campo (nome sem diferença de caixa) ou {@code null}. */
    String header(String name) {
        return headers.get(name.toLowerCase(Locale.ROOT));
    }

    /** O campo tem este item numa lista separada por vírgulas (ex.: {@code Connection: keep-alive, Upgrade}). */
    boolean headerHas(String name, String token) {
        String value = header(name);
        if (value == null) return false;
        for (String part : value.split(",")) if (part.trim().equalsIgnoreCase(token)) return true;
        return false;
    }
}
