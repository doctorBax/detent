package com.detent.app;

import io.nekohasekai.libbox.BridgeOptions;
import io.nekohasekai.libbox.BridgeSession;
import io.nekohasekai.libbox.ConnectionOwner;
import io.nekohasekai.libbox.InterfaceUpdateListener;
import io.nekohasekai.libbox.LocalDNSTransport;
import io.nekohasekai.libbox.NeighborUpdateListener;
import io.nekohasekai.libbox.NetworkInterfaceIterator;
import io.nekohasekai.libbox.PlatformInterface;
import io.nekohasekai.libbox.PlatformUser;
import io.nekohasekai.libbox.ShellSession;
import io.nekohasekai.libbox.StringIterator;
import io.nekohasekai.libbox.TunOptions;
import io.nekohasekai.libbox.WIFIState;

/**
 * Default implementations for the libbox PlatformInterface (libbox v1.14.9 has 26 methods; the app only
 * needs tun + socket protection + interfaces + platform DNS). DetentVpnService and the probe platform
 * override the ones they actually use; both share AndroidNet / AndroidDnsTransport.
 */
interface PlatformDefaults extends PlatformInterface {
    @Override
    default LocalDNSTransport localDNSTransport() {
        // Without a platform transport libbox reads /etc/resolv.conf (missing on Android) and fails.
        return AndroidDnsTransport.INSTANCE;
    }

    @Override
    default boolean usePlatformAutoDetectInterfaceControl() {
        return true;
    }

    @Override
    default void autoDetectInterfaceControl(int fd) throws Exception {}

    @Override
    default int openTun(TunOptions options) throws Exception {
        throw new IllegalStateException("tun is not available in this context");
    }

    @Override
    default ConnectionOwner findConnectionOwner(int ipProtocol, String sourceAddress, int sourcePort, String destinationAddress, int destinationPort) throws Exception {
        throw new IllegalStateException("connection owner lookup is not available");
    }

    @Override
    default void startDefaultInterfaceMonitor(InterfaceUpdateListener listener) throws Exception {
        AndroidNet.reportDefaultOnce(listener);
    }

    @Override
    default void closeDefaultInterfaceMonitor(InterfaceUpdateListener listener) throws Exception {}

    @Override
    default NetworkInterfaceIterator getInterfaces() throws Exception {
        return AndroidNet.getInterfaces();
    }

    @Override
    default boolean underNetworkExtension() {
        return false;
    }

    @Override
    default boolean underAppStore() {
        return false;
    }

    @Override
    default boolean includeAllNetworks() {
        return false;
    }

    @Override
    default void clearDNSCache() {}

    @Override
    default WIFIState readWIFIState() {
        return null;
    }

    @Override
    default void sendNotification(io.nekohasekai.libbox.Notification notification) throws Exception {}

    @Override
    default void cancelNotification(String identifier, int typeID) throws Exception {}

    @Override
    default void startNeighborMonitor(NeighborUpdateListener listener) throws Exception {}

    @Override
    default void closeNeighborMonitor(NeighborUpdateListener listener) throws Exception {}

    @Override
    default void registerMyInterface(String name) {}

    @Override
    default boolean usePlatformShell() {
        return false;
    }

    @Override
    default void checkPlatformShell() throws Exception {}

    @Override
    default ShellSession openShellSession(PlatformUser user, String command, StringIterator environ, String term, int rows, int cols) throws Exception {
        throw new UnsupportedOperationException("platform shell is not supported");
    }

    @Override
    default PlatformUser lookupUser(String username) throws Exception {
        return null;
    }

    @Override
    default String lookupSFTPServer() throws Exception {
        throw new UnsupportedOperationException("sftp is not supported");
    }

    @Override
    default String readSystemSSHHostKey() throws Exception {
        throw new UnsupportedOperationException("ssh is not supported");
    }

    @Override
    default String tailscaleHostname() {
        return "";
    }

    @Override
    default boolean usePlatformBridge() {
        return false;
    }

    @Override
    default BridgeSession createBridge(BridgeOptions options) throws Exception {
        throw new UnsupportedOperationException("bridge is not supported");
    }
}
