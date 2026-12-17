package app.dama.campanha.room;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.Locale;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Entrada numa sala hospedada num celular: desafio e resposta com o código da sala.
 *
 * <pre>
 *   convidado → DAMA1 JOIN                       (só no TCP do app; no WebSocket o desafio vem direto)
 *   anfitrião → DAMA1 CHALLENGE &lt;nonce hex, 16 bytes&gt;
 *   convidado → DAMA1 HELLO &lt;HMAC-SHA256(código, "dama-room-v1:" + nonce + ":" + aparelho) hex&gt; &lt;aparelho&gt; &lt;nome base64url&gt;
 *   anfitrião → DAMA1 OK | DAMA1 DENIED &lt;motivo&gt;
 * </pre>
 *
 * O código nunca trafega: quem escuta a Wi-Fi vê um nonce que não se repete e uma prova que só vale
 * para ele e para aquele aparelho (trocar o id do aparelho no caminho invalida a prova). Depois do
 * OK, cada mensagem é um JSON da partida, opaco para o nativo. O mesmo diálogo vale no TCP do app
 * (uma linha por mensagem) e no WebSocket dos navegadores (um quadro de texto por mensagem).
 *
 * Java puro, sem Android: testável na JVM (RoomHandshakeTest).
 */
public final class RoomHandshake {

    public static final String VERSION = "DAMA1";
    public static final String DENIED_CODE = "code";
    public static final String DENIED_BLOCKED = "blocked";
    public static final String DENIED_BUSY = "busy";
    public static final String DENIED_VERSION = "version";

    /** Mesmo alfabeto de apps/server/src/db/ids.ts (sem 0/O, 1/I). */
    private static final Pattern CODE = Pattern.compile("^[A-HJ-NP-Z2-9]{6}$");
    /** Mesmo padrão de DEVICE_ID_PATTERN em packages/protocol. */
    private static final Pattern DEVICE = Pattern.compile("^[A-Za-z0-9_-]{16,64}$");
    private static final Pattern HEX64 = Pattern.compile("^[0-9a-f]{64}$");
    private static final Pattern NONCE = Pattern.compile("^[0-9a-f]{32}$");
    private static final int MAX_NAME_CHARS = 24;
    private static final SecureRandom RANDOM = new SecureRandom();

    private RoomHandshake() {}

    /** Código digitado pela pessoa → forma canônica, ou {@code null} se não é um código válido. */
    public static String normalizeCode(String raw) {
        if (raw == null) return null;
        String code = raw.trim().toUpperCase(Locale.ROOT);
        return CODE.matcher(code).matches() ? code : null;
    }

    public static boolean isDeviceId(String device) {
        return device != null && DEVICE.matcher(device).matches();
    }

    public static String newNonce() {
        byte[] bytes = new byte[16];
        RANDOM.nextBytes(bytes);
        return hex(bytes);
    }

    /**
     * Primeira linha do app que entra. Quem conecta fala primeiro: é assim que a porta distingue o
     * app de um navegador (que começa com {@code GET}).
     */
    public static String joinLine() {
        return VERSION + " JOIN";
    }

    public static String challengeLine(String nonce) {
        return VERSION + " CHALLENGE " + nonce;
    }

    /** Nonce do desafio, ou {@code null} se a linha não é um desafio desta versão. */
    public static String parseChallenge(String line) {
        if (line == null) return null;
        String[] parts = line.split(" ", -1);
        if (parts.length != 3 || !VERSION.equals(parts[0]) || !"CHALLENGE".equals(parts[1])) return null;
        return NONCE.matcher(parts[2]).matches() ? parts[2] : null;
    }

    public static String proof(String code, String nonce, String device) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(code.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return hex(mac.doFinal(("dama-room-v1:" + nonce + ":" + device).getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 indisponível", e);
        }
    }

    public static String helloLine(String code, String nonce, String device, String name) {
        String encoded = Base64.getUrlEncoder().withoutPadding()
            .encodeToString(cleanName(name).getBytes(StandardCharsets.UTF_8));
        return VERSION + " HELLO " + proof(code, nonce, device) + " " + device + " " + encoded;
    }

    /** O que o convidado declarou. A prova é conferida à parte, em tempo constante. */
    public static final class Hello {
        public final String proof;
        public final String device;
        public final String name;

        Hello(String proof, String device, String name) {
            this.proof = proof;
            this.device = device;
            this.name = name;
        }
    }

    /** {@code null} se a linha não é um HELLO bem-formado desta versão. */
    public static Hello parseHello(String line) {
        if (line == null) return null;
        String[] parts = line.split(" ", -1);
        if (parts.length != 5 || !VERSION.equals(parts[0]) || !"HELLO".equals(parts[1])) return null;
        if (!HEX64.matcher(parts[2]).matches() || !isDeviceId(parts[3])) return null;
        if (parts[4].length() > 128) return null;
        String name;
        try {
            name = new String(Base64.getUrlDecoder().decode(parts[4]), StandardCharsets.UTF_8);
        } catch (IllegalArgumentException e) {
            return null;
        }
        name = cleanName(name);
        if (name.isEmpty()) return null;
        return new Hello(parts[2], parts[3], name);
    }

    /** Confere a prova em tempo constante (não vaza quantos caracteres acertou). */
    public static boolean verify(String code, String nonce, Hello hello) {
        byte[] expected = proof(code, nonce, hello.device).getBytes(StandardCharsets.US_ASCII);
        byte[] given = hello.proof.getBytes(StandardCharsets.US_ASCII);
        return MessageDigest.isEqual(expected, given);
    }

    public static String okLine() {
        return VERSION + " OK";
    }

    public static String deniedLine(String reason) {
        return VERSION + " DENIED " + reason;
    }

    /** {@code null} para OK; o motivo para DENIED; {@code "version"} para qualquer outra coisa. */
    public static String parseVerdict(String line) {
        if (okLine().equals(line)) return null;
        String prefix = VERSION + " DENIED ";
        if (line != null && line.startsWith(prefix)) {
            String reason = line.substring(prefix.length());
            if (reason.matches("^[a-z]{1,16}$")) return reason;
        }
        return DENIED_VERSION;
    }

    /**
     * Sem caracteres de controle nem quebras (o nome viaja numa linha), sem espaços nas pontas e no
     * máximo 24 caracteres. A validação de verdade (letras, números, ponto…) é a do servidor.
     */
    static String cleanName(String raw) {
        if (raw == null) return "";
        StringBuilder out = new StringBuilder();
        int count = 0;
        for (int i = 0; i < raw.length() && count < MAX_NAME_CHARS; ) {
            int cp = raw.codePointAt(i);
            i += Character.charCount(cp);
            if (Character.isISOControl(cp) || Character.getType(cp) == Character.FORMAT) continue;
            out.appendCodePoint(cp);
            count++;
        }
        return out.toString().trim();
    }

    private static String hex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return sb.toString();
    }
}
