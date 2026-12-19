package com.detent.app;

import java.util.List;

import io.nekohasekai.libbox.NetworkInterfaceIterator;
import io.nekohasekai.libbox.StringIterator;

/** Java-backed iterators for the gomobile-generated libbox interfaces. */
final class StringListIterator implements StringIterator {
    private final List<String> list;
    private int pos = 0;

    StringListIterator(List<String> list) {
        this.list = list;
    }

    @Override
    public boolean hasNext() {
        return list != null && pos < list.size();
    }

    @Override
    public int len() {
        return list == null ? 0 : list.size() - pos;
    }

    @Override
    public String next() {
        return list.get(pos++);
    }
}

final class NetworkInterfaceListIterator implements NetworkInterfaceIterator {
    private final List<io.nekohasekai.libbox.NetworkInterface> list;
    private int pos = 0;

    NetworkInterfaceListIterator(List<io.nekohasekai.libbox.NetworkInterface> list) {
        this.list = list;
    }

    @Override
    public boolean hasNext() {
        return list != null && pos < list.size();
    }

    @Override
    public io.nekohasekai.libbox.NetworkInterface next() {
        return list.get(pos++);
    }
}
