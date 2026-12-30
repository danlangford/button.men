"""Shared die geometry: which way each face points, and how deep to cut.

Every die is carved from a unit sphere by flat planes, one per face. Each plane sits
at the same distance from the center, so the faces are found by picking directions.
"""
from itertools import product
import numpy as np
from scipy.optimize import minimize
from scipy.spatial import HalfspaceIntersection, QhullError

PHI = (1 + 5 ** 0.5) / 2
EXACT_SIZES = (4, 6, 8, 10, 12, 20)  # dice with a known true shape
OPEN_END_RADIUS = 0.4  # Cut depth for dice under 4 sides, whose flat faces alone can never enclose a shape

def thomson_energy(coords):
    """Coulomb energy of points pushed onto the sphere, and its gradient, so the
    optimizer can spread them evenly (the Thomson problem)."""
    x = coords.reshape(-1, 3)
    length = np.linalg.norm(x, axis=1, keepdims=True)
    p = x / length
    diff = p[:, None, :] - p[None, :, :]
    dist = np.linalg.norm(diff, axis=-1)
    np.fill_diagonal(dist, np.inf)
    dist = np.maximum(dist, 1e-5)
    energy = 0.5 * np.sum(1.0 / dist)
    grad_p = -np.sum(diff / dist[..., None] ** 3, axis=1)
    # Only movement along the sphere matters, so drop the part pointing outward
    grad_x = (grad_p - np.sum(grad_p * p, axis=1, keepdims=True) * p) / length
    return energy, grad_x.ravel()

def get_balanced_nodes(n_sides):
    """Optimizes N points on a sphere using the Thomson Problem method."""
    if n_sides == 0:
        return np.zeros((0, 3))
    rng = np.random.default_rng(42)  # Seed for repeatable, identical geometric generation
    init_pts = rng.normal(size=(n_sides, 3))
    init_pts /= np.linalg.norm(init_pts, axis=1, keepdims=True)

    res = minimize(thomson_energy, init_pts.ravel(), jac=True, method='BFGS')
    optimized_pts = res.x.reshape(-1, 3)
    return optimized_pts / np.linalg.norm(optimized_pts, axis=1, keepdims=True)

def cyclic(points):
    """All cyclic rotations (x,y,z) -> (y,z,x) -> (z,x,y) of each point."""
    return [p for (a, b, c) in points for p in ((a, b, c), (b, c, a), (c, a, b))]

def stand_upright(pts, view_azim):
    """Rotates a d2 to lie flat like a coin and a d3 to stand like a prism;
    otherwise their few evenly spread points end up at a random tilt."""
    if len(pts) == 2:
        axis = pts[0]
    elif len(pts) == 3:
        axis = np.cross(pts[1] - pts[0], pts[2] - pts[0])
    else:
        return pts
    axis = axis / np.linalg.norm(axis)
    # Rodrigues rotation taking `axis` onto +z
    z = np.array([0.0, 0.0, 1.0])
    v, c = np.cross(axis, z), axis @ z
    if np.linalg.norm(v) < 1e-9:
        return pts if c > 0 else -pts
    vx = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    rot = np.eye(3) + vx + vx @ vx / (1 + c)
    pts = pts @ rot.T
    if len(pts) == 3:
        # Spin about z so a corner, not a flat side, faces the camera and two faces show
        turn = np.radians(view_azim + 60) - np.arctan2(pts[0, 1], pts[0, 0])
        cz, sz = np.cos(turn), np.sin(turn)
        pts = pts @ np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]]).T
    return pts

def exact_face_directions(n_sides):
    """Face directions of the true shape for standard dice."""
    signs = list(product([-1, 1], repeat=3))
    if n_sides == 4:     # tetrahedron
        dirs = [s for s in signs if s[0] * s[1] * s[2] == 1]
    elif n_sides == 6:   # cube
        dirs = cyclic([(1, 0, 0), (-1, 0, 0)])
    elif n_sides == 8:   # octahedron
        dirs = signs
    elif n_sides == 10:  # pentagonal trapezohedron (kite faces, like a real d10)
        elev = np.arctan(0.5)
        dirs = [(np.cos(a) * np.cos(elev), np.sin(a) * np.cos(elev), s * np.sin(elev))
                for k in range(5)
                for a, s in ((2 * np.pi * k / 5, 1), (2 * np.pi * (k + 0.5) / 5, -1))]
    elif n_sides == 12:  # dodecahedron
        dirs = cyclic([(0, s1, s2 * PHI) for s1, s2 in product([-1, 1], repeat=2)])
    elif n_sides == 20:  # icosahedron
        dirs = signs + cyclic([(0, s1 / PHI, s2 * PHI) for s1, s2 in product([-1, 1], repeat=2)])
    else:
        raise ValueError(f"No exact shape for a d{n_sides}")
    dirs = np.array(dirs, dtype=float)
    return dirs / np.linalg.norm(dirs, axis=1, keepdims=True)

def face_directions(n_sides, exact=False, view_azim=-60):
    """Outward direction of each face, found by spreading points evenly (Thomson problem).
    With exact=True, standard dice use their true shapes instead."""
    if exact and n_sides in EXACT_SIZES:
        return exact_face_directions(n_sides)
    return stand_upright(get_balanced_nodes(n_sides), view_azim)

def full_cut_radius(normals):
    """Plane radius at which the corners of the finished die just touch the sphere,
    i.e. the moment the last bit of curved surface is carved away."""
    if len(normals) < 4:  # too few faces to close off a shape (d2 coin, d3 prism)
        return OPEN_END_RADIUS
    halfspaces = np.hstack([normals, -np.ones((len(normals), 1))])  # n.x <= 1
    try:
        corners = HalfspaceIntersection(halfspaces, np.zeros(3)).intersections
    except QhullError:
        return OPEN_END_RADIUS
    return 1.0 / np.linalg.norm(corners, axis=1).max()

def face_outline(normals, k, radius, points=180):
    """Traces the edge of face k: a circle where the plane meets the sphere,
    clipped into straight segments wherever it meets a neighboring face."""
    n = normals[k]
    # Two unit vectors lying in the face's plane
    a = np.cross(n, [1.0, 0.0, 0.0] if abs(n[0]) < 0.9 else [0.0, 1.0, 0.0])
    a /= np.linalg.norm(a)
    b = np.cross(n, a)
    theta = np.linspace(0, 2 * np.pi, points, endpoint=False)
    dirs = np.outer(np.cos(theta), a) + np.outer(np.sin(theta), b)  # (P, 3)

    # Walk outward from the face center until hitting the sphere or another plane
    t = np.full(len(theta), np.sqrt(max(1.0 - radius ** 2, 0.0)))
    others = np.delete(normals, k, axis=0)
    rise = dirs @ others.T                     # how fast each other plane is approached
    gap = radius - radius * (others @ n)       # distance (in plane terms) to each other plane
    with np.errstate(divide='ignore', invalid='ignore'):
        t_planes = np.where(rise > 1e-9, gap / rise, np.inf)
    t = np.minimum(t, t_planes.min(axis=1))
    return radius * n + dirs * t[:, None]

def polyhedron_faces(normals, radius):
    """Corners of each face of a closed die, in order around the face."""
    halfspaces = np.hstack([normals, -radius * np.ones((len(normals), 1))])  # n.x <= radius
    corners = HalfspaceIntersection(halfspaces, np.zeros(3)).intersections
    # Several planes can meet at one corner, which repeats it; keep one copy of each
    unique = []
    for c in corners:
        if not any(np.linalg.norm(c - u) < 1e-7 for u in unique):
            unique.append(c)
    corners = np.array(unique)
    faces = []
    for n in normals:
        on = corners[np.abs(corners @ n - radius) < 1e-6]
        center = on.mean(axis=0)
        a = on[0] - center
        a /= np.linalg.norm(a)
        b = np.cross(n, a)
        angle = np.arctan2((on - center) @ b, (on - center) @ a)
        faces.append(on[np.argsort(angle)])
    return faces
