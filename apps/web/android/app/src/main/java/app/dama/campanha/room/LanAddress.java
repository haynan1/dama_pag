package app.dama.campanha.room;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.regex.Pattern;

/** Endereços IP literais e os IPv4 da rede local deste aparelho. Java puro. */
public final class LanAddress {

    private static final Pattern IPV4 =
        Pattern.compile("^(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)(\\.(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)){3}$");
    private static final Pattern IPV6 = Pattern.compile("^[0-9A-Fa-f:]{2,39}(%[A-Za-z0-9_.-]{1,32})?$");

    private LanAddress() {}

    /**
     * IPv4 em notação decimal ou IPv6 com ':'. Com isso, {@code InetAddress.getByName} não consulta
     * DNS — nenhum nome digitado vira tráfego para fora da rede.
     */
    public static boolean isLiteral(String host) {
        if (host == null) return false;
        return IPV4.matcher(host).matches() || (host.indexOf(':') >= 0 && IPV6.matcher(host).matches());
    }

    /** IPv4 privados das interfaces ativas: o que o anfitrião mostra para quem digita à mão. */
    public static List<String> localIpv4(PeerPolicy policy) {
        List<String> out = new ArrayList<>();
        try {
            for (NetworkInterface nic : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nic.isUp() || nic.isLoopback() || nic.isVirtual()) continue;
                for (InetAddress a : Collections.list(nic.getInetAddresses())) {
                    if (a instanceof Inet4Address && a.isSiteLocalAddress() && policy.isLocal(a)) {
                        out.add(a.getHostAddress());
                    }
                }
            }
        } catch (SocketException ignored) {
            // sem interfaces legíveis: a tela mostra só o anúncio automático
        }
        return out;
    }
}
