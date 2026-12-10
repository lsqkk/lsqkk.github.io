/** @typedef {{name: string, href: string, description?: string, tags?: string[], icon?: string, type?: string, home?: {category: string, title?: string, description?: string}}} Feature */
/** @typedef {{features: Record<string, Feature>, directories: Record<string, {name: string, items: (string | {id: string, name?: string, description?: string, tags?: string[]})[]}[]>}} FeatureRegistry */

/** @param {FeatureRegistry} registry @param {string} directory */
export function getFeatureGroups(registry, directory) {
    return (registry.directories[directory] || []).map(group => ({
        name: group.name,
        items: group.items.map(placement => {
            const id = typeof placement === 'string' ? placement : placement.id;
            const feature = registry.features[id];
            if (!feature) throw new Error('Unknown feature: ' + id);
            const overrides = typeof placement === 'string' ? {} : placement;
            return { ...feature, ...overrides, id, isApp: feature.type === 'app' };
        }),
    }));
}

const topLevelNavigation = new Set(['/posts', '/tool', '/games', '/a', '/blog']);

/** @param {FeatureRegistry} registry @param {string} directory */
export function getFeatureMenu(registry, directory) {
    return getFeatureGroups(registry, directory).map(group => ({
        title: group.name,
        items: group.items
            .filter(item => directory !== 'blog' || !topLevelNavigation.has(item.href.replace(/\/$/, '')))
            .map(item => ({
                name: item.name,
                link: item.href,
                target: /^https?:/.test(item.href) ? '_blank' : '_self',
            })),
    })).filter(group => group.items.length);
}

let registryRequest;

export function loadFeatureRegistry() {
    registryRequest ??= fetch('/assets/data/features.json', { redirect: 'error' }).then(response => {
        if (!response.ok) throw new Error('功能目录暂时无法加载');
        return response.json();
    }).catch(error => {
        registryRequest = undefined;
        throw error;
    });
    return registryRequest;
}
