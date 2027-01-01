// Looping animations (a working agent's mark, a spinner, a pulse) turn
// together. Each would otherwise count from when its element appeared, so two
// marks side by side sit at different angles.

/**
 * Puts every endless CSS animation on the page's own clock as it starts; call
 * once as the app starts.
 */
export const keepInStep = (): void => {
  document.addEventListener("animationstart", (event) => {
    if (!(event.target instanceof Element)) return
    // The subtree, for an animation on ::before or ::after.
    for (const animation of event.target.getAnimations?.({ subtree: true }) ?? [])
      if (animation.effect?.getTiming().iterations === Infinity) animation.startTime = 0
  })
}
