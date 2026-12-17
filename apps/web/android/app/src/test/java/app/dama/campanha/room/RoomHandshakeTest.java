package app.dama.campanha.room;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import org.junit.Test;

public class RoomHandshakeTest {

    private static final String DEVICE = "aparelho-teste-0001";

    @Test
    public void codigoNormalizaEDescartaAmbiguos() {
        assertEquals("ABC234", RoomHandshake.normalizeCode(" abc234 "));
        assertNull(RoomHandshake.normalizeCode("ABC23O")); // O não existe no alfabeto
        assertNull(RoomHandshake.normalizeCode("ABC231")); // nem 1
        assertNull(RoomHandshake.normalizeCode("ABC23"));
        assertNull(RoomHandshake.normalizeCode(null));
    }

    /** O mesmo vetor está em apps/web/test/rooms.test.ts: Java e navegador calculam a mesma prova. */
    @Test
    public void provaBateComOVetorCompartilhadoComONavegador() {
        assertEquals(
            "c0b5c020a878e4867099d55dd09e60c553681b809c2d81890ebc1501801b0287",
            RoomHandshake.proof("ABC234", "00112233445566778899aabbccddeeff", DEVICE));
        assertEquals("DAMA1 JOIN", RoomHandshake.joinLine());
    }

    @Test
    public void provaSoValeParaOCodigoEONonceCertos() {
        String nonce = RoomHandshake.newNonce();
        assertNotEquals(nonce, RoomHandshake.newNonce());
        String line = RoomHandshake.helloLine("ABC234", nonce, DEVICE, "Bia");
        assertFalse("o código nunca vai na linha", line.contains("ABC234"));

        RoomHandshake.Hello hello = RoomHandshake.parseHello(line);
        assertNotNull(hello);
        assertEquals("Bia", hello.name);
        assertEquals(DEVICE, hello.device);
        assertTrue(RoomHandshake.verify("ABC234", nonce, hello));
        assertFalse(RoomHandshake.verify("ABC235", nonce, hello));
        assertFalse(RoomHandshake.verify("ABC234", RoomHandshake.newNonce(), hello));
        // Trocar o aparelho no caminho invalida a prova.
        RoomHandshake.Hello swapped = RoomHandshake.parseHello(line.replace(DEVICE, "aparelho-intruso-01"));
        assertNotNull(swapped);
        assertFalse(RoomHandshake.verify("ABC234", nonce, swapped));
    }

    @Test
    public void helloMalformadoERecusado() {
        String nonce = RoomHandshake.newNonce();
        String ok = RoomHandshake.helloLine("ABC234", nonce, DEVICE, "Bia");
        assertNull(RoomHandshake.parseHello(ok.replace("DAMA1", "DAMA2")));
        assertNull(RoomHandshake.parseHello(ok + " extra"));
        assertNull(RoomHandshake.parseHello(ok.replace(DEVICE, "curto")));
        assertNull(RoomHandshake.parseHello("DAMA1 HELLO zz " + DEVICE + " Qmlh"));
        assertNull(RoomHandshake.parseHello(null));
        // Nome só com caracteres de controle vira vazio: recusado.
        assertNull(RoomHandshake.parseHello(RoomHandshake.helloLine("ABC234", nonce, DEVICE, "\u0000​")));
    }

    @Test
    public void nomeSemControleELimitado() {
        assertEquals("Ana", RoomHandshake.cleanName("  A\u0007na\n "));
        assertEquals(24, RoomHandshake.cleanName("x".repeat(80)).length());
    }

    @Test
    public void veredito() {
        assertNull(RoomHandshake.parseVerdict("DAMA1 OK"));
        assertEquals("code", RoomHandshake.parseVerdict("DAMA1 DENIED code"));
        assertEquals("version", RoomHandshake.parseVerdict("HTTP/1.1 400 Bad Request"));
        assertEquals("version", RoomHandshake.parseVerdict(null));
    }

    @Test
    public void desafio() {
        String nonce = RoomHandshake.newNonce();
        assertEquals(nonce, RoomHandshake.parseChallenge(RoomHandshake.challengeLine(nonce)));
        assertNull(RoomHandshake.parseChallenge("DAMA1 CHALLENGE 1234"));
        assertNull(RoomHandshake.parseChallenge("GET / HTTP/1.1"));
    }

    @Test
    public void leitorDeLinhasRespeitaOLimite() throws IOException {
        LineReader r = new LineReader(stream("a\r\nbb\nccc"), 8);
        assertEquals("a", r.readLine());
        assertEquals("bb", r.readLine());
        assertNull("linha sem fim no fechamento não vale", r.readLine());

        LineReader big = new LineReader(stream("x".repeat(100) + "\n"), 16);
        try {
            big.readLine();
            throw new AssertionError("deveria recusar a linha longa");
        } catch (LineReader.TooLong expected) {
            // ok
        }
    }

    @Test
    public void politicaSoAceitaRedeLocal() throws IOException {
        PeerPolicy policy = new PeerPolicy();
        assertTrue(policy.isLocal(InetAddress.getByName("192.168.1.20")));
        assertTrue(policy.isLocal(InetAddress.getByName("10.1.2.3")));
        assertTrue(policy.isLocal(InetAddress.getByName("172.20.0.9")));
        assertTrue(policy.isLocal(InetAddress.getByName("169.254.10.1")));
        assertTrue(policy.isLocal(InetAddress.getByName("fe80::1")));
        assertTrue(policy.isLocal(InetAddress.getByName("fd12:3456::1")));
        assertFalse(policy.isLocal(InetAddress.getByName("8.8.8.8")));
        assertFalse(policy.isLocal(InetAddress.getByName("2001:4860::8888")));
        assertFalse(policy.isLocal(InetAddress.getByName("127.0.0.1")));
        assertFalse(policy.isLocal(null));
    }

    @Test
    public void tentativasErradasBloqueiamPorEnderecoETotal() {
        long[] now = {0};
        PeerPolicy policy = new PeerPolicy(false, () -> now[0]);
        for (int i = 0; i < PeerPolicy.PER_ADDRESS; i++) {
            assertTrue(policy.mayTry("10.0.0.2"));
            policy.failed("10.0.0.2");
        }
        assertFalse(policy.mayTry("10.0.0.2"));
        assertTrue("outro endereço segue livre", policy.mayTry("10.0.0.3"));
        now[0] += PeerPolicy.WINDOW_MS + 1;
        assertTrue("a janela passa", policy.mayTry("10.0.0.2"));

        for (int i = 0; i < PeerPolicy.TOTAL; i++) policy.failed("10.0.1." + i);
        assertFalse("teto geral: ninguém mais tenta nesta sala", policy.mayTry("10.0.9.9"));
    }

    @Test
    public void enderecoLiteralNaoConsultaDns() {
        assertTrue(LanAddress.isLiteral("192.168.0.10"));
        assertTrue(LanAddress.isLiteral("fe80::1%wlan0"));
        assertFalse(LanAddress.isLiteral("192.168.0.256"));
        assertFalse(LanAddress.isLiteral("sala.example.com"));
        assertFalse(LanAddress.isLiteral("localhost"));
        assertFalse(LanAddress.isLiteral(null));
    }

    private static ByteArrayInputStream stream(String s) {
        return new ByteArrayInputStream(s.getBytes(StandardCharsets.UTF_8));
    }
}
