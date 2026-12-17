package app.dama.campanha.room;

import java.net.Inet6Address;
import java.net.InetAddress;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;

/**
 * Quem pode bater na porta da sala e quantas vezes pode errar o código.
 *
 * <ul>
 *   <li>Só a rede local: IPv4 privado (10/8, 172.16/12, 192.168/16), link-local e IPv6 ULA
 *       (fc00::/7). Endereço público — um roteador mal configurado com redirecionamento de porta,
 *       por exemplo — é recusado antes de qualquer byte. Loopback também: outro app do próprio
 *       celular não tem por que entrar na sala.</li>
 *   <li>Código errado: 5 tentativas por endereço a cada 10 minutos, e no máximo 20 no total
 *       enquanto a sala existir. São ~30 bits de código: adivinhar deixa de ser possível.</li>
 * </ul>
 *
 * Java puro, sem Android: testável na JVM (PeerPolicyTest).
 */
public final class PeerPolicy {

    static final int PER_ADDRESS = 5;
    static final long WINDOW_MS = 10 * 60_000L;
    static final int TOTAL = 20;

    public interface Clock {
        long now();
    }

    private final boolean allowLoopback;
    private final Clock clock;
    private final Map<String, long[]> failures = new HashMap<>();
    private int total;

    public PeerPolicy() {
        this(false, System::currentTimeMillis);
    }

    /** Para testes: loopback liberado e relógio controlado. */
    public PeerPolicy(boolean allowLoopback, Clock clock) {
        this.allowLoopback = allowLoopback;
        this.clock = clock;
    }

    public boolean isLocal(InetAddress address) {
        if (address == null) return false;
        if (address.isLoopbackAddress()) return allowLoopback;
        if (address.isSiteLocalAddress() || address.isLinkLocalAddress()) return true;
        if (address instanceof Inet6Address) {
            // Unique local (fc00::/7): a faixa "privada" do IPv6.
            return (address.getAddress()[0] & 0xfe) == 0xfc;
        }
        return false;
    }

    /** Ainda pode tentar o código a partir deste endereço? */
    public synchronized boolean mayTry(String address) {
        if (total >= TOTAL) return false;
        long[] entry = failures.get(address);
        if (entry == null) return true;
        if (clock.now() - entry[1] > WINDOW_MS) {
            failures.remove(address);
            return true;
        }
        return entry[0] < PER_ADDRESS;
    }

    public synchronized void failed(String address) {
        total++;
        long now = clock.now();
        long[] entry = failures.get(address);
        if (entry == null || now - entry[1] > WINDOW_MS) failures.put(address, new long[] {1, now});
        else entry[0]++;
        // Teto de memória: endereços esquecidos saem.
        if (failures.size() > 256) {
            Iterator<long[]> it = failures.values().iterator();
            while (it.hasNext()) if (now - it.next()[1] > WINDOW_MS) it.remove();
        }
    }
}
